import {expect, test} from 'bun:test';
import {
  parsePermissionFlags,
  permissionFlagsToCliArgs,
  resolvePermissionFlags,
} from '../../apps/cli/src/permissions/commands';

// The backend child re-parses forwarded flags; nothing the parent resolved may be lost (fail closed).
test('forwarded permission flags keep kebab-case deny and allow rules', () => {
  const resolved = resolvePermissionFlags({
    'permission-mode': 'acceptEdits',
    'disallowed-tools': ['Bash(rm:*)'],
    disallowedTools: ['Write(secrets/**)'],
    'allowed-tools': ['Read(src/**)'],
  });
  expect(parsePermissionFlags(permissionFlagsToCliArgs(resolved))).toEqual(resolved);
  expect(resolved.deny).toContain('Bash(rm:*)');
  expect(resolved.deny).toHaveLength(2);
});

test('forwarded permission flags keep bypass mode and empty launches add nothing', () => {
  const bypass = resolvePermissionFlags({'dangerously-skip-permissions': true});
  expect(parsePermissionFlags(permissionFlagsToCliArgs(bypass))).toEqual({mode: 'bypassPermissions'});
  expect(permissionFlagsToCliArgs(resolvePermissionFlags({}))).toEqual([]);
});
