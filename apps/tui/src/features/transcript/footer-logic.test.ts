import {expect, test} from 'bun:test';
import {stringCells} from '../../ui/primitives/text-layout';
import {composeDetailedFooter} from './views/footer-logic';

const base = {width: 120, toggleKey: 'ctrl+o', editorName: 'code', showingAll: false, searchActive: false};
const title = 'Showing detailed transcript · ctrl+o to toggle';

test('B2 uses the full virtual scroll hint only when it strictly fits', () => {
  const full = `${title} · ↑/↓ to scroll · v to open in code · ? for shortcuts`;
  expect(composeDetailedFooter(base)).toEqual({left: full, right: 'verbose '});
  const boundary = 2 + stringCells(full) + stringCells('verbose ');
  expect(composeDetailedFooter({...base, width: boundary}).left).toBe(`${title} · ? for shortcuts`);
  expect(composeDetailedFooter({...base, width: boundary + 1}).left).toBe(full);
  for (const width of [60, 80, 100]) {
    const {left} = composeDetailedFooter({...base, width});
    expect(left).not.toContain('↑/↓');
    if (width >= 80) expect(left).toBe(`${title} · ? for shortcuts`);
  }
});

test('B2 search, activity prefix and independent right badge precedence', () => {
  expect(composeDetailedFooter({...base, searchActive: true, badge: '2 of 7'})).toEqual({
    left: `${title} · n/N to navigate`,
    right: '2 of 7 ',
  });
  for (const status of ['working', 'dialog waiting'] as const) {
    const footer = composeDetailedFooter({...base, status});
    expect(footer.left).toStartWith(`${status} · ${title}`);
    expect(footer.right).toBe('');
    expect(composeDetailedFooter({...base, status, badge: '2 of 7'}).right.trimEnd()).toBe('2 of 7');
  }
  expect(composeDetailedFooter({...base, rightStatus: 'rendering…', badge: '2 of 7'}).right).toBe('rendering… ');
});

test('B2 non-virtual variants and remapped labels', () => {
  expect(composeDetailedFooter({...base, virtualScroll: false, showAllKey: 'ctrl+k'}).left).toBe(
    `${title} · ctrl+k to show all`,
  );
  expect(composeDetailedFooter({...base, virtualScroll: false, showingAll: true}).left).toBe(
    `${title} · ctrl+e to collapse`,
  );
  expect(
    composeDetailedFooter({...base, virtualScroll: false, suppressShowAll: true, editorName: undefined}).left,
  ).toBe(`${title} · v to open in editor`);
  expect(composeDetailedFooter({...base, toggleKey: 'alt+t', editorKey: 'x', helpKey: 'h'}).left).toBe(
    'Showing detailed transcript · alt+t to toggle · ↑/↓ to scroll · x to open in code · h for shortcuts',
  );
  expect(composeDetailedFooter({...base, searchActive: true, nextMatchKey: 'm', previousMatchKey: 'M'}).left).toBe(
    `${title} · m/M to navigate`,
  );
});

test('narrow footer keeps the toggle key visible and separates badges cleanly', () => {
  expect(composeDetailedFooter({...base, width: 40})).toEqual({
    left: 'Detailed transcript · ctrl+o back',
    right: '',
  });
  expect(composeDetailedFooter({...base, width: 66})).toEqual({
    left: 'Showing detailed transcript · ctrl+o to toggle',
    right: 'verbose ',
  });
  expect(composeDetailedFooter({...base, width: 40, searchActive: true, badge: '2 of 7'})).toEqual({
    left: 'ctrl+o back · n/N nav',
    right: '2 of 7',
  });
});

test('cell budget property for every width 24–200, wide and long labels, all states', () => {
  for (let width = 24; width <= 200; width++)
    for (const status of [undefined, 'working', 'dialog waiting'] as const)
      for (const searchActive of [false, true])
        for (const virtualScroll of [false, true])
          for (const badge of [undefined, '2 of 7', '界'.repeat(120)]) {
            const footer = composeDetailedFooter({
              ...base,
              width,
              status,
              searchActive,
              virtualScroll,
              badge,
              toggleKey: '界'.repeat(width % 17),
              editorName: '編輯器'.repeat(width % 13),
            });
            const gap = footer.left && footer.right ? 1 : 0;
            expect(2 + stringCells(footer.left) + gap + stringCells(footer.right)).toBeLessThanOrEqual(width);
            expect(footer.left + footer.right).not.toContain('\n');
          }
});
