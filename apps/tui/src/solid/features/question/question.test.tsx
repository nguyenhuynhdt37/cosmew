/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {renderSolid} from '../../testing/render-solid';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {QuestionDialog} from '.';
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
  const {QuestionRequestDialog} = await import('.');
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
