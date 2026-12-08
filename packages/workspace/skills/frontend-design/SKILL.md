---
name: frontend-design
description: Design and build restrained, editorial, production-grade web UIs with one primary accent, layered neutral surfaces, calm component density, non-occluding overlays, clean media captions, and crisp responsive layouts. Invoke before styling or redesigning web applications, landing pages, dashboards, or visual UI components.
---

Apply intentional, restrained editorial craft when designing or styling web interfaces. Prioritize hierarchy, legibility, and usability over decorative noise.

## 1. Visual Restraint & Color System (Anti-Slop)

- **One primary accent**: Commit to a single brand/action accent (`--accent`) with high-contrast foreground text (`--on-accent`, >= 4.5:1 for body text, >= 3:1 for large text/controls). Reserve it for primary actions, active states, and focus rings.
- **Layered neutral surfaces**: Define 3–4 deliberate neutral tiers (`--bg-canvas`, `--bg-rail` or `--bg-elevated`, `--bg-surface`, `--bg-raised`) separated by subtle luminance steps and crisp 1px hairline borders (`--border-subtle`, `--border-strong`). In dark themes, prefer deep charcoal/slate surfaces over pitch black with glowing gradients.
- **Semantic colors for feedback only**: Keep `error`, `success`, and `warning` strictly for validation, alerts, and status indicators—never decorate a view with 3–4 competing neon accents (such as cyan, rose, amber, and emerald together).
- **Zero unmotivated effects**: Avoid heavy glassmorphism, gratuitous `backdrop-filter: blur(...)`, neon glows, and stacked gradients. Use translucency only when scrolling content behind a surface still preserves crisp contrast.

## 2. Editorial Typography & Whitespace

- **At most two typefaces**: Pair one clean sans/display font for headings and prose with monospace (or `tabular-nums`) for eyebrows, labels, timestamps, metrics, and shortcuts using deliberate tracking.
- **Clear hierarchy & breathing room**: Establish unmistakable primary, secondary, and muted text tiers via scale, weight, and contrast instead of boxing every element. Use consistent spacing scales and generous gutters.
- **One dominant focal stage**: Anchor each view around a single primary workspace (player, canvas, editor, or core table) rather than uniform grids of identical KPI or promo cards competing for attention.

## 3. Component Density & Navigation Hygiene

- **Calm navigation chrome**: Keep sidebars, rails, and topbars scannable and quiet—group items logically, mark the active route with one subtle cue, and omit decorative clutter.
- **Per-card metadata budget**: Limit each card to 2–3 high-signal elements. Never stack badges inside badges or cover thumbnails and titles with competing pills.
- **No awkward wrapping or clipping**: Apply `min-w-0` on flexible grid/flex children, balance column widths, write concise labels, and use intentional `truncate` or `line-clamp`.

## 4. Overlays, Media & Viewport Fit (`1280×800`) Discipline

- **Explicit z-index layers & non-occluding toasts**: Use a clear stacking order (`base < sticky < drawer/sheet < modal < toast`). Position toasts/snackbars (e.g., `bottom-center`, `bottom-right`, or offset clear of panel headers) so transient alerts NEVER occlude modal/drawer close (`×`) buttons or primary actions.
- **2-pane desktop workspaces (Messenger, Inbox, Split Editors)**: Render side-by-side 2-pane columns starting at `lg:` (`>= 1024px`) — NEVER stack the sidebar list above the active detail/chat pane at `1280×800`. Constrain the workspace container to the available viewport height (`h-[calc(100dvh-<topbar>)]`, `min-h-0`, `overflow-hidden`) with independent inner scroll areas (`min-h-0 flex-1 overflow-y-auto`) so top headers stay visible and bottom composers remain pinned inside `800px` height. Hide non-essential tertiary sidebars on dedicated 2-pane views so neither pane is squeezed.
- **Vertical 9:16 media viewers (Reels / Shorts) & caption legibility**: Size the video stage and its action rail to fit completely within `1280×800` (`max-h-[calc(100dvh-<topbar>-<padding>)]`, matching `aspect-[9/16]`) so playback controls, captions, and lower action buttons never overflow past the `800px` fold. Place white overlay captions/timestamps over a dark bottom gradient scrim (`>= 4.5:1` contrast) or render controls in a crisp external footer outside the video frame. On `<video>` players with custom subtitle overlays, NEVER put `default` on `<track>` (or set `track.mode = 'hidden'` when reading cues programmatically) so native browser captions do not double-render over custom subtitles or the scrub bar.
- **Split-view, card actions & filter-bar overflow**: When drawers or split-view panels open at desktop (`1280px`) and on mobile (`375px`), keep horizontal filter/topic chip bars scrolling smoothly (`overflow-x-auto`, `shrink-0` items, clean edge padding) or wrapping cleanly (`flex-wrap`)—never clip labels mid-word or cause page-wide horizontal overflow. On multi-column card grids (e.g. Communities/Groups/People cards), give action buttons `whitespace-nowrap shrink-0` and balanced flex/grid widths so adjacent buttons never crush into single-letter truncations like `"O..."`.

## 5. Pre-Ship UI Self-Audit

Verify before finishing:

- [ ] **Tokens & contrast**: Shared CSS custom properties drive surfaces, borders, text tiers, and the single primary accent with accessible contrast across default, hover, active, and disabled states (including dark scrims behind white text on bright video/photos).
- [ ] **Keyboard & focus**: Visible `:focus-visible` rings on interactive controls, accessible labels on icon-only buttons (`×`, play/pause), and clean `Escape`/focus handling on drawers and modals.
- [ ] **All UI states**: Loading, empty, error (with retry), and boundary data (long titles, large counts, zero results) render cleanly.
- [ ] **Viewport fit & responsive (`1280×800` & `375px`)**: Checked at `1280×800` (2-pane workspaces side-by-side with composer visible, 9:16 media players fitting above the fold without overflow, card action buttons untruncated, closed and drawer/split-view open) and `375px`—no clipped chips, no toasts covering `×`, no duplicate native `<video>` captions.
- [ ] **Clean runtime**: Zero console errors, hydration warnings, or broken assets.
