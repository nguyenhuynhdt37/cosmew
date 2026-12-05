# ADR 0172 — Public Website and Bilingual Documentation (`apps/web`)

- **Status:** Accepted
- **Date:** 2026-12-05
- **Related:** [dependency-rules.md](../architecture/dependency-rules.md), [ADR 0171](0171-npm-distribution-and-self-update.md)

## Context

Cosmew needs an official public website and documentation portal (`@cosmew/web`) to introduce the coding agent harness globally in English (`/`) and Vietnamese (`/vi/`). Key requirements:

1. **Monorepo co-location with strict isolation:** Documentation and product landing copy stay synchronized with CLI/TUI capabilities (`npm`/`bun`/`pnpm` install parity from ADR 0171, permissions, sandbox, MCP, subagents, `cosmew exec`) while respecting [dependency-rules.md](../architecture/dependency-rules.md). `apps/web` must never import `@opentui/core`, `bun:sqlite`, `@napi-rs/keyring`, or `@cosmew/core`/`@cosmew/tools`/`@cosmew/security`.
2. **Domain- and subpath-agnostic static deployment:** Initial deployments target university subdomains (for example `https://cosmew.<school>.edu.vn` or subpath mounts like `/~user/cosmew`), Cloudflare Pages, or GitHub Pages without code modifications.
3. **Avoid `bunfig.toml` SolidJS preload conflicts:** Root `bunfig.toml` loads `./apps/tui/src/solid/plugin.ts`, which pins `solid-js` 1.9.12 for OpenTUI. `@astrojs/solid-js` 8.x expects `solid-js` 2.x, creating an unnecessary runtime/toolchain conflict.

## Decision

1. **Stack (`apps/web/package.json`):**
   - Use **Astro** (`^7.4.14`) and **Astro Starlight** (`^0.43.2`) in `output: 'static'` mode. Starlight supplies Shiki/Expressive Code syntax highlighting, MDX, Sitemap, i18n routing, and offline Pagefind search.
   - Power interactive landing pages via `@astrojs/react` (`^7.1.9`, MIT) + **Tailwind CSS v4** (`@tailwindcss/vite`) + **`shadcn/ui` (`radix-ui`, `cmdk`, `sonner`)** + **`Magic UI`** components (`Terminal`, `BorderBeam`, `AnimatedBeam`, `BentoGrid`, `MagicCard`, `Marquee`, `HyperText`, `ShimmerButton`, `Particles`, `Meteors`, `AuroraText`, `SparklesText`, `NumberTicker`, `Ripple`, `ScrollProgress`, `Dock`), paired with `motion` (`^15.0.1`, MIT), `cobe` (`^2.1.0`, MIT), `canvas-confetti` (`^1.9.4`, ISC), `lucide-react` (`^1.87.0`, ISC), and self-hosted Fontsource packages (`Space Grotesk`, `Inter`, `JetBrains Mono`, `Silkscreen`).
   - Keep `starlight-custom.css` separate from Tailwind CSS v4 `global.css` so Starlight documentation markdown styles stay unperturbed.
   - Keep `apps/web/tsconfig.json` separate (`extends: "astro/tsconfigs/strict"`) so web DOM/Astro types stay isolated from root `tsconfig.json` and OpenTUI JSX settings.
2. **Bilingual Routing & Visual System:**
   - Default root locale is **English** (`/`, `/docs/*`), with full **Vietnamese** parity under `/vi/` (`/vi/docs/*`).
   - Follow a 1px hairline terminal-brutalist grid system synchronized with Cosmew's TUI color tokens (Tabby Coral, Nebula Violet, Starlight Teal) and 9×8 ASCII mascot frames.
3. **Configurable Origin & Base Path:**
   - `apps/web/astro.config.mjs` reads `PUBLIC_SITE_URL` and `PUBLIC_BASE_PATH` through `normalizeSiteUrl` and `normalizeBasePath` in `apps/web/src/lib/site-config.ts`. All internal routes, canonical links, favicons, and locale switchers honor the configured base path.

## Consequences

- `apps/web` compiles cleanly to static HTML/CSS/JS + Pagefind indexes in `apps/web/dist/` (ignored in `.gitignore` and `.prettierignore`).
- `CONTRACT_VERSION` and core package dependency edges remain unchanged.
- `bun run quality` and `tests/contracts/branding-guard.test.ts` remain green without altering any core package.
