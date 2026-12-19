import {isVoiceLanguage} from '@cosmew/contracts';
import {formatVoiceStatusNotice} from '../../features/voice/main';
import {callClient} from '../../platform/client-call';
import type {CommandHost} from './types';

export async function handleVoiceOverlay(
  host: CommandHost,
  args: string,
  tr: (en: string, vi: string) => string,
): Promise<void> {
  const {client} = host;
  const trimmed = args.trim();
  const parts = trimmed ? trimmed.split(/\s+/) : [];
  const sub = (parts[0] ?? '').toLowerCase();

  if (sub === 'status') {
    host.notice(formatVoiceStatusNotice(client.voiceStatus(), tr));
    return;
  }
  if (sub === 'on' || sub === 'enable') {
    const next = await callClient(client, 'updateVoice', {preferences: {enabled: true}});
    host.notice(formatVoiceStatusNotice(next, tr));
    return;
  }
  if (sub === 'off' || sub === 'disable') {
    const next = await callClient(client, 'updateVoice', {preferences: {enabled: false}});
    host.notice(formatVoiceStatusNotice(next, tr));
    return;
  }
  if (sub === 'hold' || sub === 'tap') {
    const next = await callClient(client, 'updateVoice', {preferences: {enabled: true, mode: sub}});
    host.notice(formatVoiceStatusNotice(next, tr));
    return;
  }
  if (sub === 'autosubmit') {
    const val = (parts[1] ?? '').toLowerCase();
    const current = client.voiceStatus().preferences.autoSubmit;
    const autoSubmit = val === 'on' || val === 'true' ? true : val === 'off' || val === 'false' ? false : !current;
    const next = await callClient(client, 'updateVoice', {preferences: {autoSubmit}});
    host.notice(
      tr(
        `Voice auto-submit: ${next.preferences.autoSubmit ? 'ON' : 'OFF'}`,
        `Tự động gửi giọng nói: ${next.preferences.autoSubmit ? 'BẬT' : 'TẮT'}`,
      ),
    );
    return;
  }
  if (sub === 'lang' || sub === 'language') {
    const lang = (parts[1] ?? '').trim();
    if (!lang) {
      host.open('voice', 'language');
      return;
    }
    if (!isVoiceLanguage(lang)) {
      host.notice(
        tr(
          'Usage: /voice lang <auto|vi|en|ja|ko|zh|fr|de|es>',
          'Cách dùng: /voice lang <auto|vi|en|ja|ko|zh|fr|de|es>',
        ),
      );
      return;
    }
    const next = await callClient(client, 'updateVoice', {preferences: {language: lang}});
    host.notice(formatVoiceStatusNotice(next, tr));
    return;
  }
  if (sub === 'auto' || sub === 'clear') {
    const next = await callClient(client, 'updateVoice', {pinned: null});
    host.notice(formatVoiceStatusNotice(next, tr));
    return;
  }
  if (sub === 'test') {
    const result = await callClient(client, 'testVoice', parts[1], host.signal);
    host.notice(result.message);
    return;
  }
  if (sub === '--help' || sub === 'help') {
    host.notice(
      tr(
        'Usage: /voice [setup|providers|mic|lang <code>|status|on|off|hold|tap|autosubmit|auto|test|<filter>] · Press F5 or Alt+M to talk anytime',
        'Cách dùng: /voice [setup|providers|mic|lang <mã>|status|on|off|hold|tap|autosubmit|auto|test|<bộ lọc>] · Nhấn F5 hoặc Alt+M để nói mọi lúc',
      ),
    );
    return;
  }
  host.open('voice', trimmed || undefined);
}
