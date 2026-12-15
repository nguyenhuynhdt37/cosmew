/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {renderSolid} from '../../testing/render-solid';
import {stringCells} from '../../ui/primitives/text-line';
import {dialogFixture} from '../../testing/dialog-fixture';
import {QuestionDialog} from './main';
const DOWN = '\x1b[B',
  ENTER = '\r';
const questions = [
  {
    id: 'mode',
    header: 'Mode',
    question: 'Which mode?',
    options: [
      {label: 'Fast', description: 'Less latency'},
      {label: 'Thorough', description: 'More work'},
    ],
  },
];

test('single choice answers on Enter; Escape, Chat and unmount dismiss', async () => {
  for (const keys of [[ENTER], ['\x1b'], [DOWN, DOWN, DOWN, ENTER], []]) {
    const fixture = dialogFixture();
    fixture.client.setUserInputAvailable(true);
    const outcome = fixture.client.askUser(questions);
    const view = await renderSolid(() => <QuestionDialog />, {client: fixture.client});
    expect(view.frame()).toContain('❯ 1. Fast');
    expect(view.frame()).toContain('Chat about this');
    for (const key of keys) await view.press(key);
    await view.unmount();
    expect(await outcome).toEqual(
      keys[0] === ENTER ? {kind: 'answered', answers: {mode: {answers: ['Fast']}}} : {kind: 'dismissed'},
    );
  }
});

test('inline Other text supports deletion and submits a valid SDK answer', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const outcome = fixture.client.askUser(questions);
  const view = await renderSolid(() => <QuestionDialog />, {client: fixture.client});
  try {
    await view.press(DOWN);
    await view.press(DOWN);
    await view.press('Custom modex');
    await view.press('\x7f');
    expect(view.frame()).toContain('3. Custom mode');
    await view.press(ENTER);
    expect(await outcome).toEqual({kind: 'answered', answers: {mode: {answers: ['Custom mode']}}});
  } finally {
    await view.unmount();
  }
});

test('multiple question tabs retain answers and incomplete review redirects to the missing answer', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const outcome = fixture.client.askUser([
    ...questions,
    {...questions[0]!, id: 'other', header: 'Other', multiple: true},
  ]);
  const view = await renderSolid(() => <QuestionDialog />, {client: fixture.client});
  try {
    expect(view.frame()).toContain('☐ Mode');
    await view.press(ENTER);
    expect(view.frame()).toContain('☒ Mode');
    expect(view.frame()).toContain('Select all that apply.');
    await view.press('\x1b[C');
    expect(view.frame()).toContain('Review your answers');
    await view.press(ENTER);
    expect(view.frame()).toContain('Answer every question');
    await view.press('\x1b');
    expect(await outcome).toEqual({kind: 'dismissed'});
  } finally {
    await view.unmount();
  }
});

test('multi selections and free text survive tab navigation and submit together', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const outcome = fixture.client.askUser([
    {...questions[0]!, multiple: true},
    {...questions[0]!, id: 'second', header: 'Second'},
  ]);
  const view = await renderSolid(() => <QuestionDialog />, {client: fixture.client});
  try {
    await view.press(ENTER);
    expect(view.frame()).toContain('[✔] Fast');
    await view.press(DOWN);
    await view.press(ENTER);
    await view.press(DOWN);
    await view.press('Custom');
    await view.press('\t');
    expect(view.frame()).toContain('☒ Mode');
    await view.press(DOWN);
    await view.press(ENTER);
    expect(view.frame()).toContain('Review your answers');
    await view.press('\x1b[D');
    expect(view.frame()).toContain('Thorough');
    await view.press('\x1b[C');
    await view.press(ENTER);
    expect(await outcome).toEqual({
      kind: 'answered',
      answers: {mode: {answers: ['Fast', 'Thorough', 'Custom']}, second: {answers: ['Thorough']}},
    });
  } finally {
    await view.unmount();
  }
});

test('review Cancel dismisses all questions', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const outcome = fixture.client.askUser([...questions, {...questions[0]!, id: 'other'}]);
  const view = await renderSolid(() => <QuestionDialog />, {client: fixture.client});
  try {
    await view.press('\t');
    await view.press('\t');
    await view.press(DOWN);
    await view.press(ENTER);
    expect(await outcome).toEqual({kind: 'dismissed'});
  } finally {
    await view.unmount();
  }
});

test('renders Vietnamese 13-24 char header without truncating at 80 columns', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const outcome = fixture.client.askUser([{...questions[0]!, header: 'Phạm vi trang'}]);
  const view = await renderSolid(() => <QuestionDialog width={80} />, {client: fixture.client, width: 80});
  try {
    expect(view.frame()).toContain('Question 1/1 · Phạm vi trang');
    await view.press('\x1b');
    expect(await outcome).toEqual({kind: 'dismissed'});
  } finally {
    await view.unmount();
  }
});

for (const width of [40, 80, 120])
  test(`question frame matches Ink at ${width}`, async () => {
    const {settle} = await import('../../testing/wait');

    const fixture = dialogFixture();
    fixture.client.setUserInputAvailable(true);
    const outcome = fixture.client.askUser([{...questions[0]!, multiple: true}]);

    const solid = await renderSolid(() => <QuestionDialog width={width} />, {client: fixture.client, width});
    try {
      await settle();
      const norm = (s: string) =>
        s
          .split('\n')
          .map(l => l.trimEnd())
          .join('\n')
          .trimEnd();
      expect(norm(solid.frame())).toMatchSnapshot();
    } finally {
      await solid.unmount();
      await outcome;
    }
  });

test('numeric shortcuts, multi-select Enter on custom answer, Esc exiting typing without losing tabs, dynamic hints, and pendingCount', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const firstOutcome = fixture.client.askUser([
    {
      id: 'first',
      header: 'First',
      question: 'Pick first mode',
      options: [
        {label: 'Fast', description: 'Quick'},
        {label: 'Safe', description: 'Careful'},
      ],
    },
    {
      id: 'checks',
      header: 'Checks',
      question: 'Pick checks',
      multiple: true,
      options: [
        {label: 'Unit', description: 'Unit tests'},
        {label: 'Lint', description: 'Linting'},
      ],
    },
  ]);
  const secondOutcome = fixture.client.askUser([
    {id: 'extra', header: 'Extra', question: 'Confirm?', options: [{label: 'Ok', description: ''}]},
  ]);
  const {QuestionRequestDialog} = await import('./main');
  const firstReq = fixture.client.listPendingQuestions()[0]!;
  const view = await renderSolid(() => <QuestionRequestDialog request={firstReq} pendingCount={2} width={80} />, {
    client: fixture.client,
    width: 80,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('(1 of 2 pending)');
    expect(view.frame()).toContain('Tab/←/→ questions · Esc cancel');

    // Numeric shortcut 2 picks 'Safe' and advances to tab 2 (multi-select)
    await view.press('2');
    expect(view.frame()).toContain('Question 2/2 · Checks');
    expect(view.frame()).toContain('☒ First');
    expect(view.frame()).toContain('Space toggle');

    // Numeric shortcut 1 toggles 'Unit' in multi-select
    await view.press('1');
    expect(view.frame()).toContain('[✔] Unit');

    // Numeric shortcut 3 jumps to Type something. and enables typing (so digit '9' types into text)
    await view.press('3');
    await view.press('Custom9');
    expect(view.frame()).toContain('3. [✔] Custom9▏');

    // Esc while typing exits typing mode without discarding tab 1 or typed text
    await view.press('\x1b');
    expect(view.frame()).toContain('☒ First');
    expect(view.frame()).toContain('3. [✔] Custom9');
    expect(view.frame()).not.toContain('Custom9▏');

    // Re-enter typing on option 3 and press Enter -> moves cursor to Next rather than no-op
    await view.press('3');
    await view.press(ENTER);
    expect(view.frame()).toContain('❯ Next');

    // Pressing Enter on Next goes to Review, where numeric 1 submits all answers
    await view.press(ENTER);
    expect(view.frame()).toContain('Review your answers');
    await view.press('1');
    expect(await firstOutcome).toEqual({
      kind: 'answered',
      answers: {
        first: {answers: ['Safe']},
        checks: {answers: ['Unit', 'Custom9']},
      },
    });
  } finally {
    await view.unmount();
    fixture.client.dismissQuestion(fixture.client.listPendingQuestions()[0]?.questionId ?? '');
    await secondOutcome;
  }
});

function locateText(frame: string, needle: string): {col: number; row: number} {
  const lines = frame.split('\n');
  const row = lines.findIndex(line => line.includes(needle));
  expect(row, `expected frame to contain ${JSON.stringify(needle)}`).toBeGreaterThanOrEqual(0);
  const idx = lines[row]!.indexOf(needle);
  return {col: stringCells(lines[row]!.slice(0, idx)) + 1, row};
}

test('question footer buttons activate Enter, Tab, and Esc safely while option clicks only highlight', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const outcome = fixture.client.askUser([
    {
      id: 'first',
      header: 'First',
      question: 'Pick first mode',
      options: [
        {label: 'Fast', description: 'Quick'},
        {label: 'Thorough', description: 'Deep'},
      ],
    },
    {
      id: 'second',
      header: 'Second',
      question: 'Pick second mode',
      options: [
        {label: 'Auto', description: 'Automatic'},
        {label: 'Manual', description: 'Manual'},
      ],
    },
  ]);
  const view = await renderSolid(() => <QuestionDialog width={80} />, {client: fixture.client, width: 80, rows: 30});
  try {
    // Clicking option 2 only moves highlight without answering or advancing tabs.
    const thoroughPos = locateText(view.frame(), '2. Thorough');
    await view.mockMouse.click(thoroughPos.col, thoroughPos.row);
    await view.flush();
    expect(view.frame()).toContain('❯ 2. Thorough');
    expect(view.frame()).toContain('Question 1/2 · First');

    // Clicking Enter select on footer confirms highlighted option and moves to tab 2.
    const enterPos = locateText(view.frame(), 'Enter select');
    await view.mockMouse.click(enterPos.col, enterPos.row);
    await view.flush();
    expect(view.frame()).toContain('Question 2/2 · Second');
    expect(view.frame()).toContain('☒ First');

    // Clicking Tab/←/→ questions on footer advances to Review tab, then cycles back to First -> Second.
    const tabPos = locateText(view.frame(), 'Tab/←/→ questions');
    await view.mockMouse.click(tabPos.col, tabPos.row);
    await view.flush();
    expect(view.frame()).toContain('Review your answers');
    const reviewTabPos = locateText(view.frame(), 'Tab/←/→ questions');
    await view.mockMouse.click(reviewTabPos.col, reviewTabPos.row);
    await view.flush();
    expect(view.frame()).toContain('Question 1/2 · First');
    const tabBackPos = locateText(view.frame(), 'Tab/←/→ questions');
    await view.mockMouse.click(tabBackPos.col, tabBackPos.row);
    await view.flush();
    expect(view.frame()).toContain('Question 2/2 · Second');

    // Highlight option 2 on Second, confirm with Enter select, then confirm Submit via Enter select on Review.
    const manualPos = locateText(view.frame(), '2. Manual');
    await view.mockMouse.click(manualPos.col, manualPos.row);
    await view.flush();
    expect(view.frame()).toContain('❯ 2. Manual');
    expect(view.frame()).toContain('Question 2/2 · Second');

    const enterPos2 = locateText(view.frame(), 'Enter select');
    await view.mockMouse.click(enterPos2.col, enterPos2.row);
    await view.flush();
    expect(view.frame()).toContain('Review your answers');

    const submitPos = locateText(view.frame(), 'Enter select');
    await view.mockMouse.click(submitPos.col, submitPos.row);
    await view.flush();
    expect(await outcome).toEqual({
      kind: 'answered',
      answers: {first: {answers: ['Thorough']}, second: {answers: ['Manual']}},
    });
  } finally {
    await view.unmount();
  }

  // Esc stop editing exits free-text typing without dismissing; Esc cancel then dismisses.
  const fixture2 = dialogFixture();
  fixture2.client.setUserInputAvailable(true);
  const outcome2 = fixture2.client.askUser(questions);
  const view2 = await renderSolid(() => <QuestionDialog width={80} />, {client: fixture2.client, width: 80, rows: 30});
  try {
    const otherPos = locateText(view2.frame(), '3. Type something.');
    await view2.mockMouse.click(otherPos.col, otherPos.row);
    await view2.flush();
    await view2.press('Draft');
    expect(view2.frame()).toContain('Esc stop editing');
    const stopPos = locateText(view2.frame(), 'Esc stop editing');
    await view2.mockMouse.click(stopPos.col, stopPos.row);
    await view2.flush();
    expect(fixture2.client.listPendingQuestions()).toHaveLength(1);
    expect(view2.frame()).toContain('Esc cancel');

    const cancelPos = locateText(view2.frame(), 'Esc cancel');
    await view2.mockMouse.click(cancelPos.col, cancelPos.row);
    await view2.flush();
    expect(await outcome2).toEqual({kind: 'dismissed'});
  } finally {
    await view2.unmount();
  }
});
