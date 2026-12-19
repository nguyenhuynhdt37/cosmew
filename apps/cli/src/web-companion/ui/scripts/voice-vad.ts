export const WEB_COMPANION_SCRIPT_VOICE_VAD = `  function computeChunkRms(samples) {
    if (!samples || !samples.length) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / samples.length);
  }

  function encodeBrowserWav16k(chunks, sourceRate) {
    let total = 0;
    for (const c of chunks) total += c.length;
    if (!total) return null;
    const mono = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      mono.set(c, offset);
      offset += c.length;
    }
    const targetRate = 16000;
    const ratio = (sourceRate > 0 ? sourceRate : targetRate) / targetRate;
    const outLen = Math.max(1, Math.round(total / ratio));
    if (outLen < 160) return null;
    const buf = new ArrayBuffer(44 + outLen * 2);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);
    const writeStr = (pos, str) => {
      for (let i = 0; i < str.length; i++) bytes[pos + i] = str.charCodeAt(i);
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + outLen * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, outLen * 2, true);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.min(total - 1, Math.floor(pos));
      const i1 = Math.min(total - 1, i0 + 1);
      const frac = pos - i0;
      const s = Math.max(-1, Math.min(1, mono[i0] * (1 - frac) + mono[i1] * frac));
      view.setInt16(44 + i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
    }
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return window.btoa(binary);
  }

  function sanitizeWebChunk(raw) {
    const clean = String(raw || '').replace(/\\s+/g, ' ').trim();
    if (!clean) return '';
    if (/^(?:\\[[^\\]]*(?:silence|inaudible|blank|noise|music|no[_\\s-]?speech)[^\\]]*\\]|\\([^)]*(?:silence|inaudible|no[_\\s-]?speech)[^)]*\\)|ok_silent|i'?m not sure\\.?|[.…, \\t\\-–—]+)$/i.test(clean)) {
      return '';
    }
    return clean;
  }

  function dedupeWebOverlap(prevText, nextText) {
    const clean = sanitizeWebChunk(nextText);
    if (!clean) return '';
    const prev = String(prevText || '').trim().split(/\\s+/).filter(Boolean);
    const next = clean.split(/\\s+/).filter(Boolean);
    if (!prev.length || !next.length) return clean;
    const norm = w => w.toLowerCase().replace(/^[^\\p{L}\\p{N}_]+|[^\\p{L}\\p{N}_]+$/gu, '');
    const pNorm = prev.map(norm).filter(Boolean);
    const nNorm = next.map(norm).filter(Boolean);
    if (nNorm.length >= 3 && pNorm.length >= nNorm.length && (' ' + pNorm.join(' ') + ' ').includes(' ' + nNorm.join(' ') + ' ')) {
      return '';
    }
    const maxLen = Math.min(6, pNorm.length, nNorm.length);
    for (let len = maxLen; len >= 1; len--) {
      let ok = true;
      for (let i = 0; i < len; i++) {
        const a = pNorm[pNorm.length - len + i];
        const b = nNorm[i];
        if (!a || !b || a !== b) { ok = false; break; }
      }
      if (!ok) continue;
      const isCode = /[._\\/]|[a-z][A-Z]/.test(next[0] || '');
      if (len === 1 && !isCode && (nNorm[0] || '').length < 7) continue;
      return next.slice(len).join(' ').trim();
    }
    return clean;
  }

  function createWebVad(sampleRate, onSegment) {
    let noiseFloor = 0.012;
    let inSpeech = false;
    let speechMs = 0;
    let silenceMs = 0;
    let activeMs = 0;
    let activePeakRms = 0;
    let emitted = 0;
    let maxRms = 0;
    let preRoll = [];
    let active = [];
    let fallback = [];
    let fallbackMs = 0;

    const takeTail = (arr, ms) => {
      const out = [];
      let acc = 0;
      for (let i = arr.length - 1; i >= 0; i--) { out.push(arr[i]); acc += arr[i].ms; if (acc >= ms) break; }
      return out.reverse();
    };
    const emit = frames => {
      const b64 = encodeBrowserWav16k(frames.map(f => f.s), sampleRate);
      if (b64) { emitted++; fallback = []; fallbackMs = 0; onSegment(b64); }
    };

    return {
      push(samples) {
        const ms = (samples.length / sampleRate) * 1000;
        const rms = computeChunkRms(samples);
        if (rms > maxRms) maxRms = rms;
        const speechTh = Math.max(0.032, noiseFloor * 2.5);
        const silenceTh = Math.max(0.020, speechTh * 0.65);
        const isSpeech = inSpeech ? rms >= silenceTh : rms >= speechTh;
        const frame = { s: samples, rms, ms, isSpeech };
        if (emitted === 0) {
          fallback.push(frame); fallbackMs += ms;
          while (fallback.length > 1 && fallbackMs - fallback[0].ms >= 12000) fallbackMs -= fallback.shift().ms;
        }
        if (!inSpeech) {
          if (!isSpeech) {
            noiseFloor = Math.min(0.045, Math.max(0.008, noiseFloor * 0.9 + rms * 0.1));
            preRoll.push(frame);
            let total = 0; for (const f of preRoll) total += f.ms;
            while (preRoll.length > 1 && total - preRoll[0].ms >= 220) total -= preRoll.shift().ms;
            return;
          }
          inSpeech = true;
          active = preRoll.concat([frame]);
          preRoll = [];
          activeMs = active.reduce((a, f) => a + f.ms, 0);
          activePeakRms = rms;
          speechMs = ms;
          silenceMs = 0;
          return;
        }
        active.push(frame);
        activeMs += ms;
        if (rms > activePeakRms) activePeakRms = rms;
        if (isSpeech) { speechMs += ms; silenceMs = 0; }
        else { silenceMs += ms; noiseFloor = Math.min(0.045, Math.max(0.008, noiseFloor * 0.96 + rms * 0.04)); }

        if (speechMs >= 450 && silenceMs >= 550) {
          let lastSp = active.length - 1;
          while (lastSp >= 0 && !active[lastSp].isSpeech) lastSp--;
          let endIdx = lastSp; let pad = 0;
          while (endIdx + 1 < active.length && pad < 130) { endIdx++; pad += active[endIdx].ms; }
          const seg = active.slice(0, Math.max(1, endIdx + 1));
          const realSpeech = activePeakRms >= speechTh * 1.1 && speechMs / Math.max(1, activeMs) >= 0.25;
          preRoll = takeTail(active.slice(Math.max(1, endIdx + 1)), 220);
          active = []; inSpeech = false; speechMs = 0; silenceMs = 0; activeMs = 0; activePeakRms = 0;
          if (realSpeech) emit(seg);
          return;
        }
        if (activeMs >= 5500 && speechMs >= 450) {
          let wMs = 0; let start = active.length - 1;
          while (start > 0 && wMs < 600) { wMs += active[start].ms; start--; }
          let cut = active.length - 1; let minR = Infinity;
          for (let i = Math.max(1, start); i < active.length; i++) {
            if (active[i].rms < minR) { minR = active[i].rms; cut = i; }
          }
          const seg = active.slice(0, cut + 1);
          const realSpeech = activePeakRms >= speechTh * 1.1 && speechMs / Math.max(1, activeMs) >= 0.25;
          active = active.slice(cut + 1);
          activeMs = active.reduce((a, f) => a + f.ms, 0);
          speechMs = active.reduce((a, f) => a + (f.isSpeech ? f.ms : 0), 0);
          activePeakRms = active.reduce((m, f) => Math.max(m, f.rms), 0);
          silenceMs = 0;
          if (realSpeech) emit(seg);
        }
      },
      flushFinal() {
        const speechTh = Math.max(0.032, noiseFloor * 2.5);
        if (active.length && speechMs >= 200 && activePeakRms >= speechTh) emit(active);
        else if (emitted === 0 && fallbackMs >= 200 && maxRms >= 0.026) emit(fallback);
        active = []; preRoll = []; fallback = []; activePeakRms = 0;
      },
    };
  }
`;
