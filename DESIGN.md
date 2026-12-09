---
name: Nakara
description: The Operator's desk for a self-hosted software factory, shaped like a Slack workspace.
colors:
  bg: "#ffffff"
  chrome: "#efeef4"
  panel: "#fbfbfd"
  soft: "#f2f1f6"
  hover: "#ecebf3"
  line: "#e9e7ef"
  line2: "#d8d5e1"
  text: "#18161f"
  muted: "#5f5c6b"
  faint: "#6e6b78"
  accent: "#6d4aff"
  accent-btn: "#6d4aff"
  accent-btn-hover: "#6444eb"
  accent-soft: "#f3f0ff"
  accent-line: "#d8cdff"
  on-accent: "#ffffff"
  attn: "#9c4705"
  attn-dot: "#f59e0b"
  attn-soft: "#fff7e9"
  attn-line: "#f9dfaa"
  on-attn: "#2b1700"
  ok: "#15803d"
  ok-soft: "#e8f6ed"
  bad: "#c42b2b"
  bad-soft: "#fdeeee"
  bad-line: "#f4c4c4"
  live: "#22c55e"
  on-live: "#04210f"
  building: "#2563eb"
  reviewing: "#be185d"
  human-bg: "#ece6dc"
  human-fg: "#5b4a2e"
  me-bg: "#ebe5ff"
  me-fg: "#3b2a8f"
  code-bg: "#f8f7fb"
  log-bg: "#16141d"
  log-text: "#dcd9e5"
  log-faint: "#807c8f"
  log-line: "#2a2833"
  log-control: "#3a3845"
  log-add: "#86efac"
  log-del: "#fca5a5"
  log-hunk: "#93c5fd"
  log-bad: "#ff8a8a"
  scrim: "#14121c52"
typography:
  page-title:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "21px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  thread-title:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.018em"
  heading:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 650
    lineHeight: 1.4
  body:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "\"ss01\""
  nav:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 400
    lineHeight: 1.4
  tab:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 550
    lineHeight: 1.4
  control:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 550
    lineHeight: 1.4
  meta:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.45
  caption:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 550
    lineHeight: 1.4
  label:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.4
    letterSpacing: "0.07em"
  stat:
    fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  mono:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.7
  log:
    fontFamily: "Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.75
rounded:
  xs: "5px"
  sm: "6px"
  row: "7px"
  control-sm: "8px"
  control: "9px"
  tile: "10px"
  frame: "12px"
  card: "14px"
  modal: "18px"
  full: "999px"
spacing:
  "0.5": "2px"
  "1": "4px"
  "1.5": "6px"
  "2": "8px"
  "2.5": "10px"
  "3": "12px"
  "3.5": "14px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  top-bar: "46px"
  rail: "68px"
  sidebar: "256px"
  inbox-list: "384px"
  thread-panel: "460px"
  page: "1080px"
  settings: "860px"
  message: "680px"
  ask: "640px"
  run-card: "600px"
  drawer: "540px"
components:
  button-primary:
    backgroundColor: "{colors.accent-btn}"
    textColor: "{colors.on-accent}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 13px"
    height: "34px"
  button-primary-hover:
    backgroundColor: "{colors.accent-btn-hover}"
  button-secondary:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 13px"
    height: "34px"
  button-secondary-hover:
    backgroundColor: "{colors.soft}"
  button-small:
    rounded: "{rounded.control-sm}"
    padding: "0 10px"
    height: "30px"
  button-ghost-hover:
    backgroundColor: "{colors.soft}"
  button-danger:
    backgroundColor: "{colors.bad-soft}"
    textColor: "{colors.bad}"
    rounded: "{rounded.control}"
    height: "34px"
  icon-button:
    textColor: "{colors.muted}"
    rounded: "{rounded.control-sm}"
    size: "32px"
  icon-button-hover:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.text}"
  action-chip:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 13px"
    height: "34px"
  input:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "0 11px"
    height: "36px"
  tag:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "22px"
  tag-attention:
    backgroundColor: "{colors.attn-soft}"
    textColor: "{colors.attn}"
  status-pill:
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: "0 10px"
    height: "26px"
  badge:
    backgroundColor: "{colors.attn-dot}"
    textColor: "{colors.on-attn}"
    rounded: "{rounded.full}"
    padding: "0 6px"
    height: "18px"
  badge-live:
    backgroundColor: "{colors.live}"
    textColor: "{colors.on-live}"
  sidebar-row:
    textColor: "{colors.muted}"
    typography: "{typography.nav}"
    rounded: "{rounded.row}"
    padding: "0 10px"
    height: "30px"
  sidebar-row-current:
    backgroundColor: "{colors.accent-btn}"
    textColor: "{colors.on-accent}"
  rail-tile-current:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.accent}"
    rounded: "{rounded.tile}"
    size: "36px"
  tab:
    textColor: "{colors.muted}"
    typography: "{typography.tab}"
    padding: "0 10px"
    height: "38px"
  tab-current:
    textColor: "{colors.text}"
  feed-post-needs-you:
    backgroundColor: "{colors.attn-soft}"
    padding: "10px 20px"
  inbox-row-selected:
    backgroundColor: "{colors.accent-soft}"
    rounded: "{rounded.frame}"
    padding: "11px 10px"
  ask-card:
    backgroundColor: "{colors.attn-soft}"
    textColor: "{colors.text}"
    rounded: "{rounded.card}"
    padding: "14px 16px 16px"
    width: "{spacing.ask}"
  resolved-line:
    backgroundColor: "{colors.soft}"
    textColor: "{colors.muted}"
    rounded: "{rounded.tile}"
    padding: "9px 12px"
  run-card:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.frame}"
    width: "{spacing.run-card}"
  run-log:
    backgroundColor: "{colors.log-bg}"
    textColor: "{colors.log-text}"
    typography: "{typography.log}"
    padding: "12px 14px"
  composer:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.card}"
  card:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.card}"
    padding: "14px 16px"
  palette:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.modal}"
    width: "600px"
---

# Design System: Nakara

## 1. Overview

**Creative North Star: "The Quiet Foreman's Desk"**

Nakara is the desk where one Operator oversees a factory of coding agents. The factory works in the
background; the desk stays quiet. Most of every screen is tinted neutral (a faint violet-grey that
ties to the accent), dense and orderly like a well-kept workbench. Exactly one thing is allowed to
raise its voice: amber, which means *this waits on you*. Violet is the hand on the desk (selection,
focus, the primary action); stage colours are small labels on the drawers. If a screen has amber on
it, the Operator should see it before anything else; if it has none, the screen should feel like a
closed inbox.

The structure is Slack's, on purpose: an icon rail and a channel list on a grey chrome, one rounded
content frame, Factories as channels, each Work Item as a thread that opens in a side panel while
the feed stays visible. Density is Linear-grade (14px body, 30px rows, 1px lines) and tonal rather
than shadowed. This system rejects the generic "AI agent platform" look (dark-by-reflex, neon,
gradient text, sparkles, glassmorphism), SaaS hero-metric dashboards, Jira-style ticket forms and
chat-app theatrics, as `PRODUCT.md` lists them.

**Theme.** The scene: *the Operator checks the Inbox on a laptop in a bright room between meetings,
and later answers a Foreman's Question on a phone in a dark bedroom.* Both happen daily, so both
themes are first-class. The OS preference decides (`prefers-color-scheme`); `data-theme="light"` or
`"dark"` on the root overrides it, set by the rail's theme switch and remembered in the browser.

**Source of truth and precedence.** The mockup `docs/design/foundry-workspace.html` ("Foundry"
reads as Nakara) and the slice tickets of epic #28 (#102 to #115) carry the same measurements.
This file adopts them unchanged, **except for the deviations below**, which fix accessibility or
code-quality failures in the mockup. For a listed deviation, this file wins and the named ticket
must be updated to match; for everything else, if this file and a ticket disagree, the ticket wins
and this file is the one to fix. General design-skill rules never override this file.

| # | Mockup / ticket | This file | Why | Sync |
|---|---|---|---|---|
| D1 | `faint` light `#8a8797`, dark `#7f7c8e` | light `#6e6b78`, dark `#848193` | 3.5:1 (light) and 4.2:1 (dark, on chrome) fail the 4.5:1 rule of #28 | #102 |
| D2 | `accent-soft` light `#f1edff` | `#f3f0ff` | accent text on it was 4.49:1 | #102 |
| D3 | `log-faint` `#7f7b8e` | `#807c8f` | line numbers on the light theme's log were 4.45:1 | #102 |
| D4 | Needs-you post: 3px amber bar on the left edge | `attn-soft` fill plus a "Needs you" tag | colour-only side stripe; unreadable to screen readers and weak for colour-blind Operators | #28 |
| D5 | Done rows at `opacity: .62` | `faint` text, full opacity | opacity dropped text below 4.5:1 | #114 |
| D6 | Raw colours (`#22c55e`, `#e5484d`, `#2b1700`, `#fff`, diff and dark-chip colours) | tokens `live`, `on-live`, `bad`, `on-attn`, `on-accent`, `log-*` | no colour literal outside the theme (`npm run check` rejects them) | #102 |
| D7 | Overshoot easings (modal, toast), bouncing typing dots, scrim `backdrop-filter: blur(2px)` | ease-out-quart, opacity-only dots, flat scrim | motion conveys state, never bounce; no decorative blur | #107, #111 |
| D8 | Primary hover `filter: brightness(1.08)` | `accent-btn-hover` token (darker) | explicit token; hover keeps contrast instead of losing it | #102 |
| D9 | 1px odd gaps (3, 5, 7, 9, 11, 13px) in flex gaps and paddings | snapped to the 4px spacing scale and its half steps | one scale instead of seventeen values | #102 |

D9 applies to spacing only; radii, type sizes and the component dimensions in the frontmatter keep
the mockup's values exactly.

**Implementation.** Tokens live in `web/style.css` under `@theme`, named after the frontmatter keys
(`--color-attn-soft`, `--radius-card`, `--spacing-thread-panel`, `--text-meta`). The dark values
override the same custom properties in the two dark selectors. Utilities use those names
(`bg-attn-soft`, `rounded-card`); arbitrary values and raw palette colours are rejected by Biome.
Spacing is Tailwind's own numeric scale on a 4px base (`--spacing: 4px`), so classes mean what
they mean in any Tailwind project: `p-2` is 8px, `gap-1.5` is 6px, `px-5` is 20px. Only the steps
in the frontmatter are used. Fixed layout sizes are named tokens instead (`w-sidebar`,
`max-w-message`). This replaces the earlier named scale (`xs` 4px to `xxl` 32px), which #102
migrates: `xs` to `1`, `sm` to `2`, `md` to `3`, `lg` to `4`, `xl` to `6`, `xxl` to `8`.
Geist and Geist Mono are self-hosted (no font CDN). Icons use Lucide geometry: 24px viewBox, 2px
stroke, round caps and joins, drawn at 16px (14px inline, 18px in the rail).

**Layout.** Breakpoints: below 1180px the thread panel narrows to 420px and three-column grids go to
two; below 900px the rail and sidebar become an off-canvas drawer (menu button in the top bar,
scrim closes it), the frame loses its radius and inset, list and thread show one at a time with a
back button, and the search bar shrinks to a 34px icon. No horizontal scroll at 390px.

**Motion.** Restrained and state-only. Hover and colour changes 120 to 150ms; drawers, panels and
overlays 180 to 220ms; all with ease-out-quart (`cubic-bezier(.25, 1, .5, 1)`). A message or ask
card that *arrives live* rises 4px and fades in over 280ms; messages present on first render do not
animate. The live dot pulses (it is the only looping animation besides the log cursor).
`prefers-reduced-motion: reduce` removes all of it.

**Key Characteristics:**

- Grey chrome around one white rounded frame; tonal layers instead of shadows.
- Amber is reserved for "waits on you"; violet for selection, focus and the primary action.
- Factories are channels, Work Items are threads, decisions are ask cards inside the thread.
- Dense: 14px body, 30px sidebar rows, 34px buttons, 1px lines.
- Both themes equal; every text pair at 4.5:1 or better.

## 2. Colors

A violet-tinted neutral system with one decisive accent, one alarm colour, and small semantic
labels for stage and outcome. Strategy: **Restrained**.

### Primary

- **Foreman Violet** (`accent`): links, the current tab's underline and icon, the current rail
  tile's icon, focus rings, the planning stage, selection text. Never a fill for large areas.
- **Violet Button** (`accent-btn`): the one filled action per view (Send, Approve Spec, Start),
  the current factory's sidebar row, switches that are on. Hover darkens to `accent-btn-hover`.
- **Violet Wash** (`accent-soft`) with **Violet Edge** (`accent-line`): the selected row in lists
  and the palette, the focus halo around inputs and the composer (3px ring).

### Secondary

- **Waiting Amber**: the attention family. `attn` for text and icons that say "needs you",
  `attn-dot` for badges, dots and the budget bar at 90% or more, `attn-soft` with `attn-line` for
  ask cards, attention tags and the needs-you feed post, `on-attn` for text on an `attn-dot` badge.

### Tertiary

- **Outcome pair**: `ok` / `ok-soft` (succeeded runs, passing checks, resolved lines, the handoff
  stage) and `bad` / `bad-soft` / `bad-line` (failed runs, paused items, danger actions, the
  "new messages" divider).
- **Live Green** (`live`, text `on-live`): only running things (the Runs badge, the pulsing dot,
  the Operator's presence dot).
- **Stage labels**: intake and triage `faint`, planning `accent`, building `building`, reviewing
  `reviewing`, handoff `ok`, complete `muted`. Used on 4px stage bars, dots and stage tags only.
- **Identity colours** (data, not theme): agent types (foreman `#6d4aff`, triage `#c2410c`, spec
  `#0f766e`, implement `#2563eb`, review `#be185d`, verify `#15803d`, custom `#64748b`) and the
  factory avatar palette (`#6d4aff`, `#0e7490`, `#b45309`, `#db2777`, `#15803d`, `#2563eb`,
  `#7c3aed`, `#475569`). They fill avatar tiles with `on-accent` initials; every one holds 4.5:1
  against white. They live in a TypeScript constant, not in `@theme`, because they are data.

### Neutral

- **Paper** (`bg`): the content frame, inputs, cards, popovers.
- **Desk Grey** (`chrome`): behind the frame: top bar and rail.
- **Panel** (`panel`): hover on posts and messages, run cards, table heads.
- **Soft** (`soft`): tags, segmented controls, resolved lines, secondary hovers. **Hover**
  (`hover`): rail and sidebar hover.
- **Lines** (`line` for dividers and card edges, `line2` for control borders).
- **Ink** (`text`), **Pencil** (`muted`: secondary text, icons), **Faint** (`faint`: timestamps,
  hints, uppercase group labels).
- **People**: `human-bg` / `human-fg` for other humans' avatars, `me-bg` / `me-fg` for the
  Operator's own.
- **Log** (`log-bg`, `log-text`, `log-faint`, `log-line`, `log-control`, `log-add`, `log-del`,
  `log-hunk`, `log-bad`): the run log and diff, dark in both themes. `code-bg` for Definition files.

**Dark theme values** (same tokens; translucent ones as 8-digit hex):

| Token | Dark | Token | Dark |
|---|---|---|---|
| bg | `#111015` | attn | `#fbbf24` |
| chrome | `#1c1b22` | attn-soft | `#f5a52417` |
| panel | `#121117` | attn-line | `#f5a52442` |
| soft | `#1b1a22` | ok | `#4ade80` |
| hover | `#22202b` | ok-soft | `#4ade801a` |
| line | `#24222d` | bad | `#ff8080` |
| line2 | `#34313f` | bad-soft | `#ff6b6b1a` |
| text | `#ecebf2` | bad-line | `#ff6b6b4d` |
| muted | `#a6a3b3` | building | `#60a5fa` |
| faint | `#848193` | reviewing | `#f472b6` |
| accent | `#9a86ff` | human-bg / human-fg | `#3a3226` / `#f0dfc0` |
| accent-btn | `#7256ff` | me-bg / me-fg | `#2b2350` / `#d9d0ff` |
| accent-btn-hover | `#694feb` | code-bg | `#15141b` |
| accent-soft | `#8c76ff24` | log-bg | `#09080c` |
| accent-line | `#8c76ff61` | scrim | `#0000008c` |

Unlisted tokens (`attn-dot`, `on-*`, `live`, the other `log-*`) keep their light value.

### Named Rules

**The One Alarm Rule.** Amber means "waits on the Operator" and nothing else: not warnings in
general, not "important", not decoration. If an amber element does not lead to an action the
Operator can take, it is the wrong colour.

**The Ten Percent Rule.** Violet fills (`accent-btn`) cover at most one action per view plus the
current sidebar row. A screen with three violet buttons has two that should be secondary.

**The Word-and-Colour Rule.** No state is carried by colour alone. Every amber, red or green mark
travels with a word or an icon ("Needs you", "Paused", a check, a cross).

## 3. Typography

**Display Font:** none. Product UI; Geist carries every level.
**Body Font:** Geist (with Inter, ui-sans-serif, system-ui).
**Label/Mono Font:** Geist Mono (with ui-monospace, SF Mono, Menlo) for ids, repos, paths, models,
code and logs.

**Character:** One neutral, slightly technical sans with stylistic set `ss01` on, tightened at
heading sizes; mono appears wherever a value is something you could copy into a terminal.

### Hierarchy

- **Page title** (700, 21px, 1.3, -0.02em): Inbox, Runs, Setup headings.
- **Thread title** (700, 19px, 1.3, -0.018em): a Work Item's title; 17px in the side panel and
  16px below 900px. `text-wrap: balance`.
- **Heading** (700, 17px, -0.015em): factory channel name, workspace name, page h2, dialog titles
  (16px).
- **Title** (650, 15px): feed post titles, ask card titles, settings section heads.
- **Body** (400, 14px, 1.5): messages, descriptions, inputs. Message text caps at 680px (about
  80ch at this size; prose inside a message stays readable because messages are short).
- **Nav** (400, 14.5px): sidebar rows; 650 when the row has items waiting.
- **Tab** (550, 13.5px): channel tabs, table cells, settings labels.
- **Control** (550, 13px): small buttons, chips, segmented controls, search text.
- **Meta** (400, 12.5px): facts rows, hints, field errors, mono code.
- **Caption** (550, 12px): timestamps, tags, status pills (650), run status, footer lines.
- **Label** (700, 11px, 0.07em, uppercase): group labels, table heads, ask card labels, rail
  labels (600, no uppercase), count pills (650).
- **Stat** (700, 24px): numbers on Activity and Blueprint nodes (26px), always tabular.

Weights in use: 400, 550, 600, 650, 700, 750 (unread row titles only). Numbers that change or
compare (cost, counts, durations) use `font-variant-numeric: tabular-nums`.

### Named Rules

**The No-New-Size Rule.** The sizes above are the whole scale. A new screen picks a role; it does
not invent 13.25px.

**The Copyable-Is-Mono Rule.** `#142`, `acme/shop-web`, `docs/specs/x.md`, `opus`, a branch name:
if the Operator might paste it somewhere, it is set in Geist Mono at 0.92em of its context.

## 4. Elevation

Flat and tonal. Depth comes from three layers of tone (`chrome` behind, the `bg` frame, `panel`
and `soft` inside it) and 1px lines, not from shadows. Shadows appear only on things that float
above the frame or need a lift to read as pressed-in.

### Shadow Vocabulary

- **Seat** (`box-shadow: 0 1px 2px rgba(24,22,31,.06)`; dark `0 1px 2px rgba(0,0,0,.4)`): the
  current rail tile (plus an inset 1px `line`), the selected segment of a segmented control.
- **Float** (`box-shadow: 0 1px 2px rgba(24,22,31,.04), 0 6px 20px rgba(24,22,31,.07)`; dark
  `0 1px 2px rgba(0,0,0,.3), 0 8px 24px rgba(0,0,0,.4)`): popovers such as the @mention list and
  menus; the agent card on hover.
- **Overlay** (`box-shadow: 0 2px 6px rgba(24,22,31,.06), 0 24px 60px rgba(24,22,31,.16)`; dark
  `0 24px 64px rgba(0,0,0,.6)`): the palette, drawers, the mobile navigation drawer, toasts.

### Named Rules

**The Flat-At-Rest Rule.** Rows, posts, messages, cards and the frame have no shadow at rest.
Hover is a tone change (`panel` or `soft`), not a lift.

**The Ring-Not-Shadow Rule.** Focus and selection are drawn with rings: 2px `accent` outline at
2px offset for keyboard focus; a 3px `accent-soft` halo plus an `accent` border for focused
fields; an inset 1px `accent-line` for selected rows.

## 5. Components

### Buttons

Compact and familiar; they look like buttons in Linear or GitHub, nothing more.

- **Shape:** gently rounded (9px; 8px for the 30px small size).
- **Primary:** `accent-btn` fill, `on-accent` label, 34px high, 13px side padding, 550 weight.
  One per view.
- **Secondary:** `bg` fill, 1px `line2` border, `text` label; hover fills `soft`.
- **Ghost:** no border or fill until hover (`soft`). For toolbar and tertiary actions.
- **Danger:** `bad-soft` fill, `bad-line` border, `bad` label. Text-only danger (`bad` label,
  no fill) for "Close without merging" next to a primary.
- **Icon button:** 32px (28px small) square, 8px radius, `muted` icon; hover `soft` fill and
  `text` icon. Always has an `aria-label`. Round 36px variant in the rail.
- **States:** pressed scales to 0.98 over 80ms; disabled at 45% opacity, no hover; loading keeps
  the width and swaps the label for a spinner plus "Sending…".

### Chips

- **Action chips** (ask card options and answers): `bg` fill, `line2` border, 34px min height,
  9px radius; hover turns border and label `accent`. A chip is a button; it commits on click.
- **File chips** (spec file, draft PR): 26px, 7px radius, `bg` fill, `line` border, `muted` mono
  label with an icon; they are links.
- **Filter pills** (Inbox kinds): 28px, full radius, `line` border, `muted`; selected inverts to
  `text` fill and `bg` label; counts at 65% opacity, tabular.
- **Tags:** 22px, 6px radius, `soft` fill, `muted` caption. Variants: attention (`attn-soft`,
  `attn`, inset `attn-line`), ok, bad, accent.
- **Status pill:** 26px, full radius, 650 caption. "Needs you" (attention), "Paused" (bad), stage
  name (`soft`/`text`), Complete or Cancelled (`soft`/`faint`); a live dot leads it while a run
  runs.

### Cards / Containers

- **Corner Style:** 14px for cards, ask cards and the composer; 12px for the frame, list rows and
  run cards; 18px for the palette.
- **Background:** `bg` for cards; `panel` for run cards; `attn-soft` for ask cards.
- **Shadow Strategy:** none at rest (see Elevation).
- **Border:** 1px `line`; `bad-line` for the danger zone in Settings.
- **Internal Padding:** 14px 16px for card bodies, 12px 16px for card heads (with a `line`
  divider).
- Cards are for grouped settings, Blueprint nodes and agent profiles only. Lists, feeds and
  threads are never cards, and a card never sits inside a card.

### Inputs / Fields

- **Style:** 36px, `bg` fill, 1px `line2` border, 9px radius, 11px side padding. Read-only fields
  fill `soft` with `muted` text. Every field has a visible 13px/600 label above it; the border is
  never the only thing that identifies the field.
- **Focus:** border turns `accent` with a 3px `accent-soft` halo (150ms).
- **Error / Disabled:** `bad` border and a 12.5px `bad` message below; disabled at 45% opacity.
- **Switch:** 36×21px track, `line2` off and `accent-btn` on, 16px white knob sliding 15px
  over 180ms.
- **Segmented control:** `soft` track with 3px padding; selected segment `bg` with the Seat shadow.

### Navigation

- **Top bar** (46px, `chrome`): centred "Search Nakara" button (max 640px, 30px, 8px radius, `bg`
  fill, `line` border, ⌘K key hint in a mono kbd).
- **Icon rail** (68px, `chrome`): logo tile (36px, 10px radius, `text` fill), then Inbox (attention
  badge), Runs (live badge), Setup (attention dot), spacer, New work and theme switch as round 36px
  buttons, the Operator avatar. Each item is a 36px tile over an 11px/600 label; the current item's
  tile is `bg` with the Seat shadow, an inset `line` and an `accent` icon. Badges sit top right with
  a 2px `chrome` ring.
- **Sidebar** (256px, `bg`, inside the frame): workspace name (17px/700) with a chevron; "Find a
  factory or Work Item…" button; groups of 30px rows with 7px radius. A row is `muted`, hover
  `hover`/`text`, bold `text` when items wait, and filled `accent-btn` with `on-accent` text when
  current. Section headers show their "+" button on hover or focus. The status footer is 12px
  `faint` lines, each with a 6px coloured dot.
- **Channel tabs:** 38px, 13.5px/550, `muted`; current is `text` with a 2px `accent` underline and
  an `accent` icon; counts in an 18px `soft` pill (`attn-dot` with `on-attn` text for pending
  warnings). Horizontally scrollable with no visible scrollbar.
- **Mobile (below 900px):** rail and sidebar slide in as one drawer from the left over a `scrim`
  (220ms); a menu button in the top bar opens it, the scrim or any navigation closes it.

### Thread (signature component)

The Work Item as a conversation, in time order.

- **Header** (14px 20px, bottom `line`): meta row (factory tile, `#factory`, mono `#id` and repo,
  status pill on the right), title, facts row (12.5px `muted`: PR, Budget with a 46×5px mini bar
  that turns `attn-dot` at 90%, Issue, Requester · intake), then seven 4px stage bars with 11px
  labels (done `muted` at 55%, current `accent` and bold).
- **Day separator:** a 1px `line` with a centred full-radius pill ("Today", "Yesterday", weekday,
  date).
- **Message:** 36px avatar tile (agent type colour; `me-*` for "You"), name 700, harness as a small
  `soft` tag, 12px `faint` time; text up to 680px. Hover fills `panel`.
- **Event line:** 13px `muted` with a 24px round `soft` icon.
- **Run card:** inside its message, max 600px, `panel`, 12px radius; a 42px header with title,
  status (check `ok`, cross `bad`, or live dot), duration, cost and a chevron that rotates 90° when
  open. Open, it shows the log: `log-bg`, Geist Mono 12px/1.75, `log-faint` line numbers, a blinking
  cursor while live, `log-add`/`log-del`/`log-hunk` for diffs.
- **Ask card:** what waits on the Operator. 68px from the left (20px in the panel), max 640px,
  14px radius, `attn-soft` fill with an inset `attn-line`, an 11px uppercase `attn` label with an
  icon, a 15px/650 title, then action chips and buttons. Answered, it collapses to a **resolved
  line**: `soft`, 10px radius, `ok` check, what was decided and when.
- **Composer:** 14px radius, `line2` border, focus ring as inputs; auto-growing textarea 44 to
  160px, an @ button, the hint "Enter to send · Shift+Enter for a new line", and a 32px
  `accent-btn` send button (30% opacity while empty). Typing `@` opens a 300px Float list of agents.

### Feed post (Threads tab)

One post per Work Item: factory or agent avatar, 15px/650 title, description up to 720px, stage and
cost tags, and a "N replies" line with up to three 18px avatars in `accent`. Hover fills `panel`;
selected fills `accent-soft`. **A post that needs the Operator** (D4) fills `attn-soft` and carries
a "Needs you" attention tag with an alert icon as the first tag in its meta row. Secondary text
inside it uses `muted`, not `faint`, so it holds 4.5:1 on the tint in dark mode.

### Command palette

Opened by ⌘K / Ctrl K, the top bar search, the sidebar find button and the workspace name. 600px
wide at about 9vh from the top, 18px radius, Overlay shadow, over a `scrim`. A 16px input row, then
grouped results under 11px uppercase labels; each result is a 42px row with a 28px `soft` icon tile;
the active row is `accent-soft`. Arrows move, Enter opens, Escape closes and returns focus. The
palette is the one place a modal is the right answer.

## 6. Do's and Don'ts

### Do:

- **Do** take every value from the frontmatter tokens; if a value is missing, add a token in
  `@theme` first, then use it.
- **Do** hold 4.5:1 for all text in both themes; check new pairs in light and dark before merging.
- **Do** pair every amber, red or green mark with a word or icon (The Word-and-Colour Rule).
- **Do** show what waits on the Operator in amber on every surface it appears on: rail badge,
  sidebar row (bold plus badge), feed post (tint plus "Needs you"), Inbox group, thread ask card.
- **Do** keep actions in the thread: ask cards and the composer, not separate pages or dialogs.
- **Do** set ids, repos, paths, models and code in Geist Mono; tabular numbers for cost, counts and
  durations.
- **Do** keep every existing route and link working when a layout changes.
- **Do** check every new view at 390px wide with no horizontal scroll, in both themes.
- **Do** respect `prefers-reduced-motion`; animate only `opacity` and `transform`.

### Don't:

- **Don't** use `border-left` or `border-right` wider than 1px as a coloured accent on posts, rows,
  cards or alerts. The needs-you post is a tint plus a tag (D4), never a side stripe.
- **Don't** use amber for anything that is not waiting on the Operator (The One Alarm Rule).
- **Don't** reach for the generic "AI agent platform" look: dark mode by reflex, neon or purple
  glow, gradient text, sparkle icons, glassmorphism or `backdrop-filter` blur.
- **Don't** build SaaS hero-metric dashboards: big number, small label, gradient accent, a row of
  identical stat cards leading the page.
- **Don't** turn a Work Item into a Jira-style ticket form with every property editable in a field
  grid.
- **Don't** add chat-app theatrics: emoji reactions, bouncing typing dots, confetti, overshoot or
  elastic easing.
- **Don't** fall back to the first layout's table pages for anything that is a feed or a thread.
- **Don't** dim content with `opacity` to mean "done" or "inactive"; use `faint` text (D5).
- **Don't** write colour literals, arbitrary Tailwind values or one-off sizes in components; Biome
  rejects them and they fork the system.
- **Don't** nest cards, wrap lists in cards, or use a modal where an inline panel, drawer or ask
  card would do.
- **Don't** use `faint` text on `attn-soft`, `accent-soft` or `chrome` surfaces; use `muted` there.
- **Don't** put more than one `accent-btn` action in a view (The Ten Percent Rule).
- **Don't** write UI copy with em dashes, exclamation marks, emoji or words outside `CONTEXT.md`
  (task, ticket, bot, admin).
