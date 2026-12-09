# ADR 0171 — npm distribution (wrapper + platform binaries) and self-update

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

Cosmew depends on Bun runtime primitives (`bun:sqlite`, `bun:ffi`), native OpenTUI/Solid rendering (`@opentui/core`, `@opentui/solid`), OS keyring bindings (`@napi-rs/keyring`), and `tree-sitter-bash` WebAssembly grammars. Publishing raw TypeScript/JS sources to npm would fail for users installing globally under Node.js without Bun.

At the same time, users expect a single-command install (`npm install -g cosmew` or `bun add -g cosmew`) and built-in self-updating parity with Codex CLI and OpenCode (`cosmew update` / `cosmew upgrade`, TUI `/update`, and non-blocking startup update notifications).

## Decision

1. **Compiled binary readiness:**
   - `scripts/build-binary.ts` runs `solidPlugin` at compile time and stubs the runtime Babel preload (`./solid/plugin`) so compiled executables render Solid/OpenTUI directly without bundling `@babel/core` or reading `bun.lock`.
   - `apps/cli/src/backend-host.ts` uses `buildBackendSpawnArgs` to detect `/$bunfs/` compiled binaries and omit `cliEntryPath` (matching `backend-daemon.ts`), fixing `--standalone` and Windows binary execution.
   - `packages/tools/src/exec/shell-parse.ts` embeds `web-tree-sitter.wasm` and `tree-sitter-bash.wasm` via Bun static file imports with `require.resolve` fallback so shell command parsing stays active inside compiled binaries.
   - `packages/workspace/src/skills.ts` resolves bundled system skills alongside the compiled executable when `import.meta.dir` resides in `/$bunfs/`.

2. **npm package topology (`cosmew` + 5 platform packages):**
   - `cosmew` is a tiny CommonJS wrapper (`bin/cosmew.cjs`, zero dependencies, no `postinstall` script) declaring `optionalDependencies` pinned to the exact release version for:
     - `cosmew-darwin-arm64`, `cosmew-darwin-x64`, `cosmew-linux-x64`, `cosmew-linux-arm64`, `cosmew-windows-x64`.
   - Each platform package restricts `os` and `cpu`, ships `bin/<binary>` (`0755` on Unix) and bundled `skills/`, and sets `preferUnplugged: true`.
   - `scripts/publish-npm.ts` publishes all platform packages first, waits for HTTP 200 registry visibility for every platform package (preventing npm optional-dependency 404 gaps), and only then publishes the `cosmew` wrapper.
   - `.github/workflows/release.yml` builds native binaries across a 5-OS matrix (`macos-14`, `macos-15-intel`, `ubuntu-latest`, `ubuntu-24.04-arm`, `windows-latest`), generates `SHA256SUMS.txt`, creates the GitHub Release, and publishes to npm with `--provenance` (OIDC Trusted Publishing).

3. **Self-update (`apps/cli/src/updater/*`) and TUI integration:**
   - `cosmew update` / `cosmew upgrade` (fast-path in `apps/cli/src/index.ts`) and TUI `/update` (`/upgrade`) detect the active install method (`npm`, `bun`, `pnpm`, `yarn`, `homebrew`, `standalone`, `source`) via `COSMEW_WRAPPER_PATH` and `realpathSync(process.execPath)`.
   - Startup update notifications run only in shipped production builds (`isProductionRuntime`: compiled binaries under `/$bunfs/` / `~BUN` or npm wrappers via `COSMEW_WRAPPER_PATH`, excluding source checkouts and `NODE_ENV=test|development`; `COSMEW_FORCE_UPDATE_CHECK=1` allows explicit host verification). Cached update availability is peeked synchronously without network I/O (`peekCachedUpdate`) for immediate display on both Fullscreen and Inline welcome/composer surfaces, followed by an asynchronous refresh after the TUI becomes ready (1.5s deferred timer, 2.5s fetch timeout, atomic `0600` cache in `~/.cosmew/update-check.json` with 12h TTL) so TUI startup latency is unaffected.
   - Available updates render as a persistent, single-row `UpdateBanner` above the composer footer (clickable to run `/update` or dismiss for the session, surviving `/clear` and transitioning to a restart confirmation after `/update`) plus a compact badge on `WelcomeHero`/`Welcome`.
   - Update preferences (`updates.autoCheck`, `updates.channel`, `updates.registry`) are read strictly from user-owned `~/.cosmew/settings.json` or environment variables (`COSMEW_NO_UPDATE_CHECK=1`, `CI=true`); repository settings are never consulted.
   - On Windows, npm, pnpm, Yarn, and Bun upgrades return `scheduled` (exit 0) once a detached PowerShell helper starts. Quit all Cosmew windows so the helper can wait for the caller and any running instance of its executable before upgrading. The result includes a per-update log in the state directory.
   - Windows users on v0.5.0 must close Cosmew and run `npm install -g cosmew@latest` once. That release's built-in npm updater can fail with `spawn npm.cmd EINVAL`.
   - Standalone binary updates verify SHA-256 against `SHA256SUMS.txt` before atomically replacing the executable (renaming the running `.exe` to `.old` on Windows to avoid `EPERM` locking) and politely ask idle detached workspace backends (ADR 0151) to retire so the next launch avoids `PROTOCOL_MISMATCH`.

## Consequences

- No new external npm dependencies or package DAG edges are introduced (`apps/cli` owns the updater; `apps/tui` consumes optional host callbacks; IPC protocol version remains unchanged).
- `CONTRACT_VERSION` and SQLite schema remain unchanged.
- Live npm publishing requires authenticating the npm account / configuring npm Trusted Publishing for `nguyenhuynhdt37/cosmew` before pushing the first `v*.*.*` release tag.
