---
name: frontend-design
description: Design and build adaptive, production-grade web UIs—from calm editorial product utilities to expressive, brand-rich visual experiences—with intentional art direction, generated visual assets, crisp contrast, non-occluding overlays, clean media captions, and verified responsive layouts. Invoke before styling or redesigning web applications, landing pages, dashboards, portfolios, or visual UI components.
---

Apply **Adaptive Visual Craft** when designing or styling web interfaces: commit to a deliberate art direction matched to the user's goal, prioritize visual hierarchy, legibility, and usability, and avoid flat boilerplate or disjointed AI slop.

## 1. Adaptive Visual Craft: Choose the Right Mode & Color Discipline

Select one primary mode upfront based on the product's purpose (or blend deliberately when an app has both marketing and workspace surfaces):

- **Mode A — Calm Editorial / Product Utility** (IDEs, dashboards, inboxes, admin tools, settings, documentation):
  - **Layered neutral surfaces**: Define 3–4 deliberate neutral tiers (`--bg-canvas`, `--bg-rail` or `--bg-elevated`, `--bg-surface`, `--bg-raised`) separated by subtle luminance steps and crisp 1px hairline borders (`--border-subtle`, `--border-strong`). In dark themes, favor deep charcoal/slate over pitch black.
  - **One primary accent**: Commit to a single brand/action accent (`--accent`) with high-contrast foreground text (`--on-accent`) reserved for primary actions, active states, and focus rings.
  - **High scannability**: Prioritize clean information density, crisp alignment, and quiet chrome so users focus on data and workflows.
- **Mode B — Expressive / Brand-Rich Visuals** (landing pages, portfolios, consumer apps, product launches, campaigns, media showcases):
  - **Intentional lighting & depth**: Use cohesive tonal layering, soft ambient light pools, directional elevation shadows, and tactile surfaces to create genuine spatial depth rather than flat monochrome boxes.
  - **Art-directed gradients & translucent/glass surfaces**: Use rich multi-stop gradients, subtle surface grain, or frosted/glass layers purposefully to frame hero stages and floating chrome—always paired with controlled surface opacity or contrast scrims so every text layer stays strictly `>= 4.5:1`.
  - **Bold display typography & bespoke focal point**: Anchor the above-the-fold experience with an unmistakable centerpiece (custom artwork, interactive product visual, editorial photography, or rich media stage) and expressive display framing.
- **Universal Anti-Slop Guardrails (both modes)**:
  - **Accessible contrast**: Enforce `>= 4.5:1` for body text and `>= 3:1` for large text, icons, and interactive controls across default, hover, active, and disabled states (including dark/light scrims behind text placed over imagery or video).
  - **Cohesive palette discipline**: Never throw 3–4 competing neon accents onto one screen without a unified art direction; keep semantic colors (`error`, `success`, `warning`) strictly for validation, alerts, and status indicators.

## 2. Typography, Hierarchy, Motion & Whitespace

- **Harmonious type system (2–3 faces max)**: Pair an expressive display/editorial face (Mode B) or crisp geometric/humanist sans (Mode A) with a highly legible body sans, plus monospace (or `tabular-nums`) for eyebrows, labels, timestamps, metrics, code, and shortcuts with deliberate tracking.
- **Clear hierarchy & breathing room**: Establish unmistakable primary, secondary, and muted text tiers via scale, weight, and contrast instead of boxing every element in identical borders. Use consistent spacing scales and generous gutters.
- **One dominant focal stage**: Anchor each view around a single primary focal point (hero artwork, interactive stage, player, canvas, editor, or core table) rather than uniform grids of identical KPI or promo cards competing for attention.
- **Subtle, purposeful motion**: Use crisp micro-interactions, smooth state transitions, and restrained entrance choreography (`transform`/`opacity`) to reinforce spatial relationships; always honor `prefers-reduced-motion: reduce`.

## 3. Generated Visual Assets (`generate_image`)

When `generate_image` is available in the session, use real generated artwork wherever imagery elevates the UI beyond what CSS or geometric vector shapes can achieve:

- **When to call `generate_image`**:
  - Hero artwork, key visuals, and campaign headers for landing pages, portfolios, and consumer apps.
  - Editorial illustrations, custom scene art, avatars/mascots, and feature spot visuals.
  - Product mockups, packaging, tactile 3D-style hardware/object renders, and rich album/media cover art.
  - Atmospheric backgrounds, lighting backdrops, or subtle photographic/abstract textures.
  - **Do not hand-code crude complex `<svg>` illustrations** (characters, landscapes, detailed objects, fake photography) or ship empty gradient placeholder boxes when `generate_image` can produce art-directed imagery. Reserve inline SVG for crisp UI icons, geometric logos, data charts, and minimal structural accents.
- **Prompting checklist for crisp, cohesive UI assets**:
  - **Subject & composition**: Specify the focal subject, camera angle/framing, and intentional negative space (safe area) if headlines or CTAs sit over or beside the artwork.
  - **Lighting & mood**: Name the lighting setup explicitly (e.g., soft studio key + rim light, diffused natural daylight, warm atmospheric dusk, chiaroscuro) and overall mood.
  - **Palette matching UI CSS tokens**: Anchor background and highlight colors directly to your page's `--bg-canvas`, `--bg-surface`, and `--accent` hues so assets blend seamlessly instead of looking like pasted stock art.
  - **Materials & style consistency**: Specify tactile rendering details (matte ceramic, brushed anodized aluminum, editorial grain photography, crisp 3D studio render, risograph) and reuse the same art-direction vocabulary across sibling visuals.
  - **Negative clutter**: Explicitly keep assets clean—no random embedded text, watermarks, distorted UI chrome, or noisy background clutter competing with real DOM copy.
  - **Aspect ratio, quality & wiring**: Match `aspect_ratio` to the actual container (`16:9` or `21:9` for hero banners, `4:3` or `3:2` for feature cards, `1:1` for avatars/square tiles, `9:16` or `3:4` for mobile/portrait stages) and use `quality: "high"` for hero/key visuals. Save generated files into the project's static assets folder (e.g., `public/images/` or `src/assets/`), reference them via valid relative/public URLs, and apply descriptive `alt`, explicit aspect ratios, and `object-cover` to prevent layout shift (CLS).
- **Fallback when `generate_image` is unavailable**: Lean on intentional CSS lighting, multi-stop atmospheric gradients, subtle SVG noise/grid textures, or crisp geometric marks—never broken image paths or sloppy hand-drawn SVG scenes.

## 4. Component Density & Navigation Hygiene

- **Calm, scannable navigation chrome**: Keep sidebars, rails, and topbars logical and uncluttered—group items cleanly, mark the active route with a clear cue, and omit decorative noise.
- **Per-card metadata budget**: Limit each card to 2–3 high-signal elements. Never stack badges inside badges or cover thumbnails and titles with competing pills.
- **No awkward wrapping or clipping**: Apply `min-w-0` on flexible grid/flex children, balance column widths, write concise labels, and use intentional `truncate` or `line-clamp`.

## 5. Overlays, Media & Viewport Fit (`1280×800`) Discipline

- **Explicit z-index layers & non-occluding toasts**: Use a clear stacking order (`base < sticky < drawer/sheet < modal < toast`). Position toasts/snackbars (e.g., `bottom-center`, `bottom-right`, or offset clear of panel headers) so transient alerts NEVER occlude modal/drawer close (`×`) buttons or primary actions.
- **2-pane desktop workspaces (Messenger, Inbox, Split Editors)**: Render side-by-side 2-pane columns starting at `lg:` (`>= 1024px`) — NEVER stack the sidebar list above the active detail/chat pane at `1280×800`. Constrain the workspace container to the available viewport height (`h-[calc(100dvh-<topbar>)]`, `min-h-0`, `overflow-hidden`) with independent inner scroll areas (`min-h-0 flex-1 overflow-y-auto`) so top headers stay visible and bottom composers remain pinned inside `800px` height. Hide non-essential tertiary sidebars on dedicated 2-pane views so neither pane is squeezed.
- **Vertical 9:16 media viewers (Reels / Shorts) & caption legibility**: Size the video stage and its action rail to fit completely within `1280×800` (`max-h-[calc(100dvh-<topbar>-<padding>)]`, matching `aspect-[9/16]`) so playback controls, captions, and lower action buttons never overflow past the `800px` fold. Place white overlay captions/timestamps over a dark bottom gradient scrim (`>= 4.5:1` contrast) or render controls in a crisp external footer outside the video frame. On `<video>` players with custom subtitle overlays, NEVER put `default` on `<track>` (or set `track.mode = 'hidden'` when reading cues programmatically) so native browser captions do not double-render over custom subtitles or the scrub bar.
- **Split-view, card actions & filter-bar overflow**: When drawers or split-view panels open at desktop (`1280px`) and on mobile (`375px`), keep horizontal filter/topic chip bars scrolling smoothly (`overflow-x-auto`, `shrink-0` items, clean edge padding) or wrapping cleanly (`flex-wrap`)—never clip labels mid-word or cause page-wide horizontal overflow. On multi-column card grids (e.g. Communities/Groups/People cards), give action buttons `whitespace-nowrap shrink-0` and balanced flex/grid widths so adjacent buttons never crush into single-letter truncations like `"O..."`.

## 6. Pre-Ship UI Self-Audit

Verify before finishing:

- [ ] **Art direction & visual polish**: Mode A (Calm Editorial) or Mode B (Expressive / Brand-Rich) fits the user's intent, with deliberate hierarchy, spatial depth, cohesive color tokens, and zero flat placeholder feel or AI slop.
- [ ] **Generated assets & media integration**: Any `generate_image` assets match the UI palette, load cleanly from project paths, fill their container aspect ratio without distortion or awkwardly cropped focal subjects, and carry accessible `alt` text.
- [ ] **Tokens & contrast**: Shared CSS custom properties drive surfaces, borders, text tiers, accents, and gradients/glass layers with accessible contrast (`>= 4.5:1` body, `>= 3:1` controls, including scrims behind text over photos/video).
- [ ] **Keyboard, focus & motion**: Visible `:focus-visible` rings on interactive controls, accessible labels on icon-only buttons (`×`, play/pause), clean `Escape`/focus handling on drawers/modals, and `prefers-reduced-motion` support.
- [ ] **All UI states**: Loading, empty, error (with retry), and boundary data (long titles, large counts, zero results) render cleanly.
- [ ] **Viewport fit & responsive (`1280×800` & `375px`)**: Checked at `1280×800` (2-pane workspaces side-by-side with composer visible, 9:16 media players fitting above the fold without overflow, card action buttons untruncated, closed and drawer/split-view open) and `375px`—no clipped chips, no toasts covering `×`, no duplicate native `<video>` captions.
- [ ] **Live screenshot self-critique (when browser/screenshot MCP tools are available)**: Open the running app in a real browser, inspect screenshots at desktop (`1280×800`, default and open drawer/modal states) and mobile (`375px`), critique visual craft, spacing, contrast, and asset framing, and refine any flat, cramped, or misaligned regions before concluding.
- [ ] **Clean runtime**: Zero console errors, hydration warnings, or broken assets.
