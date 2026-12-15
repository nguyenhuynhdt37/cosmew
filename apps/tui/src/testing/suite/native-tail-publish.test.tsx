/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {dialogFixture} from '../dialog-fixture';
import {buildSearchIndex, findMatches} from '../../features/transcript/search';
import {Transcript} from '../../features/transcript/main';
import {TranscriptComputations} from '../../features/transcript/contexts';
import {transcriptPlainText} from '../../features/transcript/model';
import {useTranscript} from '../../features/transcript/use-transcript';
import {MarkdownComputations} from '../../ui/content/markdown/types';
import {MarkdownTailRenderable} from '../../ui/content/markdown/markdown-tail';
import {renderSolid} from '../render-solid';

test('same-block publishes go directly to native text with no transcript store projections', async () => {
  const {client} = dialogFixture();
  let transcript!: ReturnType<typeof useTranscript>;
  let computations = 0;
  const count = () => computations++;
  const [detailed, setDetailed] = createSignal(false);
  const view = await renderSolid(
    () => {
      transcript = useTranscript(() => 118);
      return (
        <TranscriptComputations.Provider value={count}>
          <MarkdownComputations.Provider value={count}>
            <Transcript
              tailStream={transcript.tail}
              items={transcript.items}
              detailed={detailed()}
              width={120}
              animate={false}
              showSpinner={false}
            />
          </MarkdownComputations.Provider>
        </TranscriptComputations.Provider>
      );
    },
    {client, width: 120},
  );
  const write = spyOn(MarkdownTailRenderable.prototype, 'write');
  try {
    transcript.begin('Prompt');
    transcript.applyEvent({type: 'textDelta', text: 'First block.'});
    transcript.flush();
    const metadata = transcript.items;
    computations = 0;
    write.mockClear();
    for (let at = 0; at < 20; at++) {
      transcript.applyEvent({type: 'textDelta', text: ' x'});
      transcript.flush();
    }
    console.info(
      `P6 streamed tail: ${computations} tracked Solid computations, ${write.mock.calls.length} native writes / 20 publishes`,
    );
    expect(computations).toBe(0);
    expect(transcript.items).toBe(metadata);
    expect(write).toHaveBeenCalledTimes(20);
    await view.flush();
    expect(view.frame()).toContain('First block.' + ' x'.repeat(20));

    transcript.applyEvent({type: 'textDelta', text: '\n\nSecond block.'});
    transcript.flush();
    expect(transcript.items.at(-1)?.content).toEndWith('Second block.');
    transcript.applyEvent({type: 'textDelta', text: ' final_suffix'});
    transcript.applyEvent({
      type: 'completed',
      finishReason: 'stop',
      usage: {inputTokens: null, outputTokens: null, costUSD: null},
    });
    expect(transcript.items.at(-1)).toMatchObject({
      content: 'First block.' + ' x'.repeat(20) + '\n\nSecond block. final_suffix',
      streaming: false,
    });
    const completed = transcript.items;
    expect(findMatches(buildSearchIndex(completed), 'final_suffix')).toHaveLength(1);
    expect(transcriptPlainText(transcript.snapshot())).toContain('Second block. final_suffix');
    expect(transcript.items).toBe(completed);
    setDetailed(true);
    await view.flush();
    expect(view.frame()).toContain('Second block. final_suffix');
  } finally {
    write.mockRestore();
    await view.unmount();
  }
});
