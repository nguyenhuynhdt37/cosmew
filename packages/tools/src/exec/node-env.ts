/**
 * Cosmew defaults `NODE_ENV` to `production` for itself (apps/cli/src/index.ts) and records the
 * value it injected here. User commands and hooks must see the user's ORIGINAL environment: an
 * injected `NODE_ENV=production` makes `npm install` skip devDependencies in the user's project.
 * The marker carries the injected value so a `NODE_ENV` the user changed afterwards is kept.
 * The `COSMEW_` prefix keeps the marker itself out of host and hook environments.
 */
export const COSMEW_INJECTED_NODE_ENV = 'COSMEW_INJECTED_NODE_ENV';

/** True when `NODE_ENV` in `env` is the value Cosmew injected, not one the user set. */
export function isInjectedNodeEnv(env: NodeJS.ProcessEnv): boolean {
  const injected = env[COSMEW_INJECTED_NODE_ENV];
  return injected !== undefined && env.NODE_ENV === injected;
}
