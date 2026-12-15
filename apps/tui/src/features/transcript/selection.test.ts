import {expect, test} from 'bun:test';
test('native viewport hides Jump to bottom while drag-selecting and resets after release or clearing', async () => {
  const {createComponent} = await import('solid-js');
  const {renderSolid} = await import('../../testing/render-solid');
  const {TranscriptViewport} = await import('./viewport/main');
  const view = await renderSolid(
    () =>
      createComponent(TranscriptViewport, {
        items: Array.from({length: 20}, (_, index) => ({
          id: String(index),
          role: 'assistant' as const,
          content: `line ${index + 1}`,
        })),
        width: 60,
        rows: 6,
        animate: false,
      }),
    {width: 60, rows: 6},
  );
  try {
    expect(view.frame()).toContain('line 20');
    await view.press('\x1b[5~');
    expect(view.frame()).toContain('Jump to bottom');
    let row = view
      .frame()
      .split('\n')
      .findIndex(line => line.includes('line '));
    await view.mockMouse.pressDown(4, row);
    await view.flush();
    expect(view.frame()).toContain('Jump to bottom');
    await view.mockInput.pressKeys([`\x1b[<32;12;${row + 1}M`]);
    await view.flush();
    expect(view.frame()).not.toContain('Jump to bottom');
    await view.mockMouse.release(11, row);
    await view.flush();
    expect(view.frame()).toContain('Jump to bottom');
    view.renderer.clearSelection();
    row = view
      .frame()
      .split('\n')
      .findIndex(line => line.includes('line '));
    await view.mockMouse.pressDown(4, row);
    await view.flush();
    await view.mockInput.pressKeys([`\x1b[<32;12;${row + 1}M`]);
    await view.flush();
    expect(view.frame()).not.toContain('Jump to bottom');
    view.renderer.clearSelection();
    await view.flush();
    expect(view.frame()).toContain('Jump to bottom');
  } finally {
    await view.unmount();
  }
});
