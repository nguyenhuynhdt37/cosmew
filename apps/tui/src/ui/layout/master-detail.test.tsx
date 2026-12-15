/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {renderSolid} from '../../testing/render-solid';
import {createKeybindings} from '../../contexts/keymap';
import {Box, Text} from '../primitives/primitives';
import {InspectorActions, MasterDetailPane, canSplitMasterDetail, useMasterDetailFocus} from './master-detail';

describe('MasterDetailPane & useMasterDetailFocus', () => {
  test('canSplitMasterDetail enforces minimum width and rows thresholds', () => {
    expect(canSplitMasterDetail(84, 18)).toBe(true);
    expect(canSplitMasterDetail(120, 40)).toBe(true);
    expect(canSplitMasterDetail(83, 24)).toBe(false);
    expect(canSplitMasterDetail(80, 24)).toBe(false);
    expect(canSplitMasterDetail(40, 15)).toBe(false);
    expect(canSplitMasterDetail(100, 15)).toBe(false);
  });

  test('navigates between master and detail columns with arrow keys and Esc without closing parent', async () => {
    const triggered: string[] = [];
    let parentClosed = 0;

    function Harness(props: {width: number; rows: number; arrowFocus?: boolean}) {
      const actions = () => [
        {id: 'run', label: 'Run primary', onTrigger: () => triggered.push('run')},
        {id: 'edit', label: 'Edit item', onTrigger: () => triggered.push('edit')},
      ];
      const focus = useMasterDetailFocus({
        enabled: () => canSplitMasterDetail(props.width, props.rows),
        actions,
      });
      createKeybindings({
        Select: {
          'select:cancel': () => {
            parentClosed++;
          },
        },
      });
      return (
        <MasterDetailPane
          width={props.width}
          rows={props.rows}
          arrowFocus={props.arrowFocus}
          focus={focus}
          actions={actions()}
          master={w => (
            <Box width={w}>
              <Text>Master list</Text>
            </Box>
          )}
          detail={() => (
            <Box flexDirection="column">
              <Text>Detail preview</Text>
              <InspectorActions
                actions={actions()}
                focused={focus.detailFocused()}
                cursor={focus.actionCursor()}
                onInvoke={idx => focus.invokeAction(idx)}
                arrowHint={props.arrowFocus}
              />
            </Box>
          )}
          compactDetail={() => <Text>Compact footer detail</Text>}
        />
      );
    }

    const view = await renderSolid(() => <Harness width={100} rows={24} />, {width: 100, rows: 24});
    try {
      expect(view.frame()).toContain('Master list');
      expect(view.frame()).toContain('Detail preview');
      expect(view.frame()).toContain('Run primary');
      expect(view.frame()).not.toContain('❯ Run primary');

      await view.press('\x1b[C');
      expect(view.frame()).toContain('❯ Run primary');

      await view.press('\x1b[B');
      expect(view.frame()).toContain('❯ Edit item');

      await view.press('\r');
      expect(triggered).toEqual(['edit']);

      await view.press('\x1b');
      expect(view.frame()).not.toContain('❯ Edit item');
      expect(parentClosed).toBe(0);

      await view.press('\x1b');
      expect(parentClosed).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('arrowFocus false leaves plain Right untouched and switches focus on Alt+Right', async () => {
    let plainRightCount = 0;
    const [triggered, setTriggered] = createSignal('');

    function Harness() {
      const actions = () => [{id: 'apply', label: 'Apply change', onTrigger: () => setTriggered('applied')}];
      const focus = useMasterDetailFocus({enabled: () => true, actions});
      createKeybindings({
        Settings: {
          'settings:next': () => {
            plainRightCount++;
          },
        },
      });
      return (
        <MasterDetailPane
          width={100}
          rows={24}
          arrowFocus={false}
          focus={focus}
          actions={actions()}
          master={() => <Text>{`count:${plainRightCount}`}</Text>}
          detail={() => (
            <InspectorActions
              actions={actions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          )}
        />
      );
    }

    const view = await renderSolid(() => <Harness />, {width: 100, rows: 24});
    try {
      await view.press('\x1b[C');
      expect(plainRightCount).toBe(1);
      expect(view.frame()).not.toContain('❯ Apply change');

      await view.press('\x1b[1;3C');
      expect(view.frame()).toContain('❯ Apply change');

      await view.press('\r');
      expect(triggered()).toBe('applied');
    } finally {
      await view.unmount();
    }
  });
});
