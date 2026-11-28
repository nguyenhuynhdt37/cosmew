#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// The dynamic boundary ensures React/Ink evaluate only after the environment is set.
process.env.NODE_ENV ??= 'production';
await import('../../tui/src/solid/plugin');
if (process.env.NODE_ENV === 'production') await import('./production-jsx');
await import('./main');
export {};
