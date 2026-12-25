# Design tokens

`app/public/shared/ui/tokens.css` holds every colour and every component value the Salesforce Order Management Operations Console and OM Service Console use. Both pages link it (`tokens.css` and `../tokens.css`), so the two apps look like one product across their supported palettes. `app/public/design/` shows each token live in each theme. Locally that's `http://localhost:5178/design/`; it's also on the hosted page.

## Rules

- **Style with tokens, never with raw values.** Spacing (`gap`, `margin`, `padding`), font sizes and weights, radii, transitions and tints come from the scale below; a value between two steps snaps to the nearer one. A page's `<style>` keeps raw only what's layout: grids, widths, heights and positions, `0` and 1px hairlines, negative offsets, `calc()`, spacing above 24px other than 32px (a page's padding, an indent to a column), animation loops, and blends of two colours past `--tint-line`. No hex or `rgb()` colour lives outside the theme blocks in `tokens.css`. `themes.test.mjs` checks both pages: colours and undeclared `var()`s in their stylesheets, and the scale (`offScale()`) in their stylesheets and `style="…"` attributes.
- **A new colour is a new token in every applicable theme block**, and it must pass the contrast tests: 4.5:1 for text on every surface (`--bg`, `--panel`, `--panel2`, `--raise`), 3:1 for data colours and control borders.
- **Component tokens refer to theme colours.** They hold no colour of their own: `--btn-primary-bg:var(--signal)`. Change a component's look in one place, and both apps follow.
- **Tones are mixed, not added.** A tinted fill, outline or alert takes its tone with `color-mix(in srgb, var(--tone) var(--tint-fill), transparent)`, using `--tint-fill` (16%), `--tint-line` (45%), `--tint-on` (13%, a selected state), `--tint-alert` (10%) or `--tint-row` (8%).
- **Text on a tint mixes in ink.** A tinted fill lowers the contrast of whatever sits on it. Tone text on one is `color-mix(in srgb, var(--tone) var(--tint-ink), var(--ink))` (`--tint-ink` is 70%), and `--muted` steps up to `--ink2`. Each page has one `:is(…)` rule for the tinted surfaces that hold text.
- **Fade colour, never text.** Something out of focus turns grey (`filter:grayscale(1)`) and `--muted`; `opacity` would fade its text below 4.5:1.
- **Page-local custom properties are fine** when an element passes its colour to its children: `--c` (a lane's or series' colour), `--k` (a key's), `--promo-*`.

## Themes

Operations Console offers Light (`sf-light`, default) and Dark (`sf-dark`). The token reference uses `omc.designTheme` independently. The Operations preference uses `omc.theme.v2`; older Standard/SLDS preferences map to Light or Dark. The standalone Service app retains its existing five choices and `omc.theme` preference.

The shared stylesheet retains Standard and SLDS palettes for the standalone Service app. Operations Console uses the two V4 palettes listed above, Light and Dark; invalid theme values fall back to Light.

| Group | Tokens | Use |
|---|---|---|
| Surfaces | `--bg` `--panel` `--panel2` `--raise` | page, card, inset or hover, selected or raised |
| Lines | `--line` `--line2` | divider; control outline (3:1) |
| Text | `--ink` `--ink2` `--muted` `--on-accent` | body, secondary, quietest at 4.5:1, text on a filled accent |
| Accents | `--signal` `--signal2` `--green` `--amber` `--red` `--agent` | action, good, warning, bad, Agentforce |
| Status text | `--signal-ink` `--green-ink` `--amber-ink` `--red-ink` | Operations Console status text (4.5:1 on its background) |
| Status fills | `--signal-fill` `--green-fill` `--amber-fill` `--red-fill` | Operations Console dots, bars and chart marks (3:1 against adjacent colours) |
| Neutral fills | `--chip` `--chip2` | tags, tracks |
| Overlays | `--scrim` `--shade` `--bg-grad` | behind a drawer, shadow colour, backdrop glow |
| Chart series | `--d1` … `--d6` | categorical, always in this order |
| Order steps | `--st1` … `--st4`, `--st-done` `--st-fail` `--st-warn` `--st-run`, `--st-o1` … `--st-o3` | a record's status, early to late, then outcomes, then anything else |
| Sequential | `--ramp1` … `--ramp4` | amounts, low to high |
| Map | `--land` `--land-line` `--lbl` `--lbl-ink` | land, outline, labels on dark and light fills |
| Brand | `--brand-grad` `--img-bg` | logo mark; a product photo's backdrop |
| Font | `--font` | Archivo in Standard, the system font in the Salesforce themes |

## Scale

**Sizes and spacing are rem** (`--sp-*`, `--fs-*`), so text and layout follow the browser's font size. The root font size stays at the browser default (16px), never set in px, so 16px = 1rem: 8px is 0.5rem, 14px 0.875rem, 12.5px 0.78125rem. Figma stays in px; the tables below list the px a token comes to at the default size. `tokens-rem.test.mjs` fails if one of these goes back to px.

| Group | Tokens |
|---|---|
| Space | `--sp-1` 2px · `--sp-2` 4 · `--sp-3` 6 · `--sp-4` 8 · `--sp-5` 10 · `--sp-6` 12 · `--sp-7` 14 · `--sp-8` 16 · `--sp-9` 20 · `--sp-10` 24 · `--sp-11` 32; `--gutter` 20 (a page's edge) |
| Radius | `--radius-xs` 3 (bar end) · `-sm` 5 (square tag) · `-md` 8 (control) · `-lg` 10 (popover, note) · `-xl` 12 (card, also `--r`) · `-2xl` 16 (dialog) · `-pill` · `-round` |
| Type size | `--fs-3xs` 10.5 · `-2xs` 11 · `-xs` 11.5 · `-sm` 12 · `-md` 12.5 (controls) · `-base` 13 (dense tables) · `-body` 14 · `-lg` 16 · `-xl` 18 · `-2xl` 20 · `-3xl` 22 · `-4xl` 24 · `-kpi` 30 · `-hero` 48 |
| Weight | `--fw-light` 300 · `--fw-normal` 400 · `-medium` 500 · `-semibold` 600 · `-bold` 700 · `-black` 800. The same in every theme, as Figma's text styles: Light for big numbers and titles, Semibold for strong text and controls |
| Type, other | `--lh-tight` `--lh-body`, `--stretch-title` `--stretch-figure` (Archivo's width), `--font-mono` |
| Line height | `--lh-xs` 1rem (16px) · `--lh-sm` 1.25rem (20px) · `--lh-md` 1.5rem (24px) · `--lh-lg` 1.75rem (28px) · `--lh-xl` 2rem (32px) · `--lh-2xl` 2.25rem (36px) · `--lh-3xl` 2.5rem (40px) · `--lh-4xl` 3.25rem (52px), from Figma's text styles (font size / line height): caption .75rem/1rem (12/16px), body .875rem/1.25rem (14/20px), body-large 1rem/1.5rem (16/24px), subheading 1.25rem/1.75rem (20/28px), heading 1.5rem/2rem (24/32px), page 1.75rem/2.25rem (28/36px) and title 1.875rem/2.25rem (30/36px), kpi 2.25rem/2.5rem (36/40px), display 3rem/3.25rem (48/52px) |
| Labels | `--label-size` `--label-track` (KPI, field), `--th-size` `--th-track` (table header), `--section-size` `--section-track` (card heading) |
| Elevation | `--shadow-1` menu · `--shadow-2` popover, tooltip · `--shadow-3` dialog |
| Motion | `--dur-fast` .15s · `--dur-med` .25s · `--dur-slow` .7s; `--ease-out` `--ease-pop` `--ease-settle`. Turn animation off under `prefers-reduced-motion`. |
| Layers | `--z-raised` 1 · `--z-float` 5 · `--z-header` 9 · `--z-scrim` 10 · `--z-drawer` 11 · `--z-agent` 12 · `--z-menu` 20 · `--z-toast` 30 · `--z-full` 50 |
| Focus | `--focus-ring` `--focus-offset`: the same ring on everything that takes focus. Under `forced-colors` (Windows high contrast) the ring turns `Highlight`, and selected chips, tabs and options turn `Highlight` / `HighlightText` (the block at the end of `tokens.css`) |
| Next step | `--next-ring` `--next-offset` `--next-glow` `--next-pulse`: OM Service Console rings what to press next in a change Agentforce filled in (`.agent-next`), in `--agent`, with a halo that pulses out from it |

## Components

| Component | Tokens | Notes |
|---|---|---|
| Button | `--btn-pad` `--btn-radius` `--btn-weight` `--btn-bg` `--btn-line` `--btn-hover-line`; `--btn-primary-bg/-ink`; `--btn-danger-bg/-ink`; `--btn-ghost-ink`; `--btn-sm-pad/-size`; `--btn-lg-pad/-size`; `--btn-disabled-opacity` | One primary per view, for the next step. Danger changes or cancels something. |
| Pill (status) | `--tag-size` `--tag-pad` `--tag-radius` `--tag-bg` `--tag-ink` | A dot (`<s>`, `--dot-size`) in the status colour, or toned with `--tint-fill`. |
| Badge (a fact) | the tag tokens, `--badge-line` | Outlined; toned with `--tint-line`. |
| Chip (a filter) | `--chip-size` `--chip-pad` `--chip-line` | `.on` takes the primary button's fill (console) or `--tint-on` (Service). |
| Square tag | `--tag-square-size/-pad/-radius/-bg/-weight` | Severity, kind, count. |
| Field | `--field-bg` `--field-line` `--field-focus` `--field-radius` `--field-pad` | Inputs, selects, textareas. |
| Card | `--card-bg` `--card-line` `--card-radius` `--card-pad` | Zones, KPIs, record cards. |
| Popover | `--pop-bg` `--pop-line` `--pop-radius` `--pop-shadow` | Menus, tooltips, search results. |
| Table | `--th-ink` `--th-weight` `--cell-pad` `--row-line` `--row-hover` | |
| Chart | `--chart-grid` `--chart-axis` `--chart-axis-size` `--chart-track` `--chart-bar` `--chart-hbar` `--chart-bar-radius` `--chart-col-gap` `--chart-line` `--chart-grid-weight` `--chart-ring` `--chart-ring-gap` `--chart-ring-cap` `--chart-hover` `--chart-mark-line` `--chart-key` `--chart-key-radius` | Series colours are `--d1` … `--d6`, statuses `--st*`, amounts `--ramp*`, set from script as `'var(--d1)'`. V4 uses roomier rounded bars and a slimmer, square-ended donut. |

## Builds

- **Edit view and live console:** `build-artifact.mjs` inlines `tokens.css` as a `<style>` where the page links it (an artifact is one file).
- **In-org UI bundles:** `build-ui-bundle.mjs` versions the link (`tokens.css?v=…`) as it does scripts. For OM Service Console it ships `tokens.css` in the flat bundle (`SHARED_CSS`) and turns `../tokens.css` into `tokens.css`. `design/` isn't in either bundle.
- **Local server:** serves `/tokens.css` and `/design/`.

## As an artifact

`node app/tools/build-artifact.mjs --tokens` builds the reference page as one self-contained file, `app/artifact/om-design-tokens.html`. It inlines `tokens.css`, fetches nothing, and opens from `file://` too. Claude Code sessions on this Mac can't publish artifacts, because managed settings force Bedrock. There are two ways in:

- **Cowork:** the `om-console-live` skill (`node app/tools/build-live-artifact.mjs --skill`, see `docs/live-artifact.md`) carries the page. Ask Cowork to *publish the Order Management design tokens*. It needs no connector and gets no `mcp_tools`.
- **Anywhere else that takes an HTML artifact** (claude.ai, a Claude Code session on the Anthropic API): hand it the built file as it is.

Rebuild and republish after changing `tokens.css` or `design/`. The page shows what the file held when it was built.

## Operations Console V4 layout

The UX-only integration of PR 143 uses these layout tokens without changing shared theme colors or data semantics.

| Token | Purpose |
|---|---|
| `--ux-nav-width` | Retained V4 layout measurement |
| `--ux-nav-rail` | Retained V4 layout measurement |
| `--ux-nav-item` | Retained V4 layout measurement |
| `--ux-top-height` | Retained V4 layout measurement |
| `--ux-card-radius` | Retained V4 layout measurement |
| `--ux-page-size` | Retained V4 layout measurement |
| `--ux-icon-stroke` | Retained V4 layout measurement |
| `--ux-scope-width` | Retained V4 layout measurement |
| `--ux-overview-card` | Retained V4 layout measurement |
| `--ux-network-height` | Retained V4 layout measurement |

| `--ux-mix-size` | Exception ring size from V4 |
| `--ux-exception-row` | Exception row height from V4 |
| `--ux-status-width` | V4 status card minimum width |
