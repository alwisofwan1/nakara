# Phone redesign, part 2: Activity, Agents and Automations

> **Status: approved by the Operator on 2026-12-27**, with Q1 approved, Q2 = a and
> Q3 = a. Work Item 44. Part 1 is
> [`phone-redesign.md`](phone-redesign.md) (Work Item 43, PR 271).

## Ringkasan untuk Operator

- Activity, Agents dan Automations memakai gaya **Gema** yang sudah disetujui.
  Tiap halaman dibuka oleh satu kalimat besar di bidang ungu, misalnya
  "4 need you" atau "4 of 9 on".
- **Activity:** Work Item tampil lebih dulu. Angka hasil, kualitas dan pelajaran
  pindah ke bawahnya. Sekarang Work Item pertama baru muncul setelah menggulir
  satu layar penuh.
- **Automations:** mengetuk satu automation langsung membuka detailnya. Sekarang
  detail itu terbuka jauh di bawah layar, jadi ketukan terasa tidak berfungsi.
- **Agents:** Foreman tampil di bidang ungu, timnya di lembar bawah.
- Keadaan kosong, memuat dan gagal ikut digambar ulang.
- Tidak ada aksi yang hilang. Beberapa pindah tempat; daftarnya ada di "Where
  everything goes".
- Keputusan Anda dicatat di "Questions for the Operator". Desktop tidak berubah.

![Papan mockup](../design/phone/c-gema-2-board.png)

## Summary

Part 1 gave the phone a header, a bottom navigation and a new thread. The three
other daily pages still show their desktop content, stacked. This work gives them
the Gema layout, with their empty, loading and error states, and the forms one
tap away. It needs no server change. Desktop does not change.

**Phone** means below `--breakpoint-drawer` (900px). **Desktop** means 900px and
wider. The smallest supported viewport is 360 by 640px.

## Questions for the Operator

The Operator answered on 2026-12-27, with the recommended answers. They are the ones
drawn and specified here.

| # | Question | Options | Answer |
|---|---|---|---|
| Q1 | Is the look approved, with Work Items first on Activity? | approve, change | **approved**, Work Items first |
| Q2 | What does a tap on a Work Item open? | **a** its thread, in the new look; **b** its own page, in the old look, as today | **a** (behavior 12, `threadBack`, V9) |
| Q3 | Do the agent's page and New agent join this work? | **a** yes; **b** later | **a** (behaviors 19 to 22) |

- The approval includes the new tokens and every wording in "Tokens and
  `DESIGN.md`".
- O1 to O3 and every page marked "out" stay out.
- The automation's details and New automation are part of the Automations page
  itself, so they are always in.

## Findings on the current phone screens

Measured on `main` (`559a755`) with the test server at 390 by 844px.

| # | What the Operator sees | Cause |
|---|---|---|
| F1 | The first Work Item on Activity starts at 907px, below the first screen. | Outcomes and the Best-of-N table stand first (`web/routes/f.$slug.activity.tsx`). |
| F2 | A tap on an automation seems to do nothing. Its details start at 2032px, and the page does not scroll there. | Below 1100px `.automations-layout` is a column, and `.automation-pane` stands under the whole list (`web/styles/automations.css`). New automation has the same fault. |
| F3 | An agent's description is squeezed into a 60px column. | `.agent-chip` does not shrink, and `.agent-child` is indented (`web/styles/agents.css`). |
| F4 | A switch is 32 by 16px, and an automation's name is 18px high. | Desktop sizes. |
| F5 | A tap on a Work Item leaves the new look: old top bar, breadcrumb, no navigation. | The row links to `/items/$itemId`, which part 1 left out. |
| F6 | iOS zooms the page when a field of an agent or automation gets focus. | The fields are 14px or smaller. |
| F7 | What some numbers mean is unreadable on a phone. | The text is in `title` attributes, which need a pointer. |

## Mockups

Source: [`c-gema-2.html`](../design/phone/c-gema-2.html), beside part 1's file.
It is self-contained and uses invented content. Its header and navigation are part 1's.

| Screen | Light | Dark |
|---|---|---|
| Activity | [PNG](../design/phone/c-gema-2-activity-light.png) | [PNG](../design/phone/c-gema-2-activity-dark.png) |
| Activity, whole page | [PNG](../design/phone/c-gema-2-activity-full-light.png) | [PNG](../design/phone/c-gema-2-activity-full-dark.png) |
| Agents | [PNG](../design/phone/c-gema-2-agents-light.png) | [PNG](../design/phone/c-gema-2-agents-dark.png) |
| One agent, unsaved | [PNG](../design/phone/c-gema-2-agent-light.png) | [PNG](../design/phone/c-gema-2-agent-dark.png) |
| One agent, Settings | [PNG](../design/phone/c-gema-2-agent-settings-light.png) | [PNG](../design/phone/c-gema-2-agent-settings-dark.png) |
| New agent | [PNG](../design/phone/c-gema-2-agent-new-light.png) | [PNG](../design/phone/c-gema-2-agent-new-dark.png) |
| Automations | [PNG](../design/phone/c-gema-2-automations-light.png) | [PNG](../design/phone/c-gema-2-automations-dark.png) |
| One automation | [PNG](../design/phone/c-gema-2-automation-light.png) | [PNG](../design/phone/c-gema-2-automation-dark.png) |
| New automation | [PNG](../design/phone/c-gema-2-automation-new-light.png) | [PNG](../design/phone/c-gema-2-automation-new-dark.png) |
| Every state, and long names | [PNG](../design/phone/c-gema-2-states-light.png) | [PNG](../design/phone/c-gema-2-states-dark.png) |

A script checked every screen at 390px and at 360px, in both themes: nothing
spills out of the frame, and all text that is not disabled has at least 4.5:1
contrast (lowest 4.60).
If a mockup and this text disagree, this text wins.

## Product behavior

### The page head (all three pages)

1. The violet field continues under the header. It holds, from top to bottom: a
   small label row, a main line, and a note. The rounded sheet starts below it.
2. The label is the page's `h1`: "Activity", "Agents" or "Automations". On a page
   one tap deeper, the label row is a back link: "← Agents" or "← Automations".
   There the main line is the `h1`.
3. The label row holds at most one action at its right, as an outlined pill with
   an icon and words. It is 32px high, with a 40px touch height.
4. The head scrolls away. On Activity and on an agent's page, a row of choices
   stands under it. That row stays under the header, as the Threads filter does.
5. Main line and note:

| Page | Main line | Note |
|---|---|---|
| Activity | "4 need you", "1 needs you" or "Nothing needs you" | "6 open, $148.26 spent" |
| Agents | the Foreman's name | its description, then harness and model |
| One agent | its name | its description |
| New agent | "New agent" | today's sentence about the factory's defaults |
| Automations | "4 of 9 on" | today's sentence "When something happens, …" |
| One automation | its display name | the same facts as in its list row |
| New automation | "New automation" | "Writes a new file in automations/." |

6. A long name in the main line takes at most two lines, then "…".

### Activity

7. The choices are All, GitHub, Telegram, Schedule and Manual. The pill is "Hide
   complete". Both keep their URL parameters.
8. The sheet shows, in this order: the repository hint if it applies, the Work
   Items by stage, Outcomes, Quality, Learning, Lessons.
9. A stage is a row with a chevron, its name and its count. It folds and unfolds.
   Complete starts folded, as today.
10. A Work Item row holds:
    - a disc with the first letter of its agent, in the agent's colour, as in a
      Work Item thread; a `building` ring while the agent runs; a complete item
      has a quiet disc in `phone-soft`;
    - the title, at most two lines;
    - one line of facts: agent and "running", `#id`, cost, age;
    - its tags: what it needs from the Operator, then every chip of today.
11. A chip with a URL is its own link. The rest of the row opens the Work Item.
12. (Q2) The row opens `/f/$slug/threads?item=ID`. The thread's back arrow then
    says "Back to Activity" and returns there, with the same choice, the same folded
    stages and the same scroll position. The browser's Back does the same.
13. Outcomes, Quality and Learning are plain rows between hairlines: name and
    note at the left, value at the right. They are not cards. The Best-of-N table
    and its warning about few items stay under Outcomes.
14. "About these numbers" unfolds the explanations that are `title` texts today:
    one in Outcomes, one or two in Quality, one in Learning. It uses the same
    words.
15. Lessons keep their count, rule, how, "Why this lesson exists", "Show all N
    lessons" and "Edit lessons".

### Agents

16. The Foreman is the head, and the whole main line, note and chevron are one
    link to its page. The pill is "New agent".
17. The other agents are rows on the sheet: a disc with the first letter in the
    agent's colour, name, description (at most three lines), harness and model,
    chevron. The full description is on the agent's page.
18. The place shows the tree: the field leads, the sheet is the team. The lines
    of the desktop tree are not drawn.

### One agent, and New agent (Q3)

19. The choices under the head are the tabs Prompt, Automations, Runs and
    Settings, with today's content in today's order.
20. When something is unsaved, a bar docks above the navigation: "Unsaved
    changes", Discard and Save changes. Without changes there is no bar. With the
    keyboard open, the navigation hides and the bar stands on the keyboard.
21. The git note, the save error, the conflict text with Reload, and the Danger
    zone keep their words and their behavior.
22. New agent keeps its fields. Cancel and Create agent stand at the end of the
    form. The sentence about defaults moves to the head.

### Automations

23. The pill is "New automation". A row holds: a disc with the trigger's icon,
    the name (at most two lines), the description (at most two lines), one tag
    per trigger with today's words, one line of facts, and the switch.
24. The facts line has the data of "Last / next" and "Items":
    - with a schedule: "Next 2026-12-28 06:00 UTC, 12 items";
    - with a schedule, and off: "Disabled, schedule next …, 1 item";
    - with a schedule that never fires: "No match within 5 years, 0 items";
    - else the last item: "Last #352, 2026-12-27 03:44 UTC, 31 items";
    - else "No items yet".
25. The switch is 46 by 26px with a touch area of at least 44 by 40px. It never
    opens the row. The rest of the row opens the details.
26. **Details and New automation replace the list.** The page scrolls to its top.
    The header and the navigation stay. The back link, Escape, the browser's Back
    and a tap on Automations in the navigation close them. The list returns to
    its old scroll position, and focus returns to the row's name.
27. In the details, the pill is "Run now". Enabled is the first row of the sheet.
    When it is off, the sentence "Disabled automations do not run. Turn it on to
    run it now." stands under it. The rest keeps today's order.
28. Discard and Save stand under the part they save, as today. Settings and
    instructions stay two separate saves.

### Empty, loading and error states

| Page | State | Today | On a phone |
|---|---|---|---|
| Activity | loading | text | "Loading activity…" in the head, and still placeholder rows |
| | failed, nothing loaded | "Activity unavailable. Retrying…" | "Activity unavailable", the error's text, **Try again (new)** |
| | no work | box with New work | the same words and action, new look |
| | no repository | box with Add repository | the same; with items, it stands above them |
| | no match | one line of text | the same sentence, **Show all (new)** |
| Agents | loading | "Loading…" after 1s | "Loading…" in the head, and still placeholder rows, after the same delay |
| | failed | "This page failed to load", Try again | "Agents unavailable", the error's text, Try again |
| | no agents | box with New agent | the same words and action, new look |
| One agent | loading, failed, not found | the shared texts | loading and failed as on Agents, "Agent unavailable"; not found does not change |
| Automations | loading | text | "Loading automations…" in the head, and still placeholder rows |
| | failed | alert with Retry | "Automations unavailable", the error's text, Retry |
| | failed, with an older list | the alert above the list | the alert above the list |
| | none | "No automations defined." | the same words as a title, one sentence, **New automation in the middle** |

29. A state is a still drum, a title, one sentence and at most one button. The
    drum's rings are dashed after a failure.
30. The head has no pill when the state itself holds the same action. In an empty
    or failed state, the head shows no main line that repeats the state's title.
31. Placeholder rows do not move and are hidden from screen readers. The loading
    text has `role="status"`. A failed state has `role="alert"`.
32. Try again shows "Trying…" and is disabled until the request ends.
33. A page that already shows data keeps it when a refresh fails, as today.

## Where everything goes

"Same" means the same words in the same order of the page. Nothing disappears.

### Activity

| Today | On a phone |
|---|---|
| Title; open, need you, spent | Head: label, note, main line |
| Source: five choices | Row of choices under the head |
| Hide complete | Pill in the head |
| Merge rate, Closed unmerged, Revisions, Cost, Cycle time, with notes | **Moved** below the Work Items |
| Best-of-N table, warning about few items | **Moved** with Outcomes |
| Heading "Work Items" | Visually hidden; the stages say it |
| Stage: fold, name, count | Same |
| Item: agent icon with its name in a tooltip, running | **Changed**: letter disc, and the name as text |
| Item: `#id`, title, needs-you tag, chips and their links, cost, age | Same data; title cut after two lines |
| Quality per scorer, Learning | Same, as rows |
| Four `title` explanations | **Now readable**: "About these numbers" |
| Lessons, Why, Show all, Edit lessons | Same |
| New work, Add repository (empty states) | Same |

### Agents, one agent, New agent

| Today | On a phone |
|---|---|
| Foreman's card | **Moved** to the head |
| Agent cards: tile, name, description, harness, model | Rows; description cut after three lines |
| Tree lines | **Not drawn**; the place shows it (18) |
| "+ New agent" at the foot of the list | **Moved** to the head |
| ← Agents, name, description | Head |
| Save changes, disabled until something changes | **Changed**: only while something is unsaved, in the bar with Discard |
| Git note, error, conflict, Reload | Same |
| Four tabs and all their fields, links and lists | Same |
| Delete agent and its dialog | Same |
| New agent: Cancel, Create agent at the top | **Moved** to the end of the form |

### Automations

| Today | On a phone |
|---|---|
| Title, description of the page, New automation | Head |
| Name, description, triggers, last or next, items, switch | One row (23, 24) |
| Labels "Last / next" and "Items" | **Changed** to words in the facts line |
| Selected row's highlight | Not needed: the details replace the list |
| Close | **Changed** to the back link |
| Run now, and why it is disabled | Head pill, and a sentence under Enabled |
| Enabled, inside Settings | **Moved** to the first row |
| Name, trigger kinds, label, cron with its next run, Slack IDs, Starts with | Same |
| Save, Discard, errors, conflict, Reload | Same |
| Instructions, Save instructions, Discard | Same |
| Runner, Model, Idle timeout | Same |
| Recent items | Same; they open as in 12, with "Back to Automations" |
| Delete automation and its dialog | Same |
| New automation: all fields, Enabled, Cancel, Create automation | Same |

## Linked pages: in or out

| Page | In? | Why |
|---|---|---|
| Automation details, New automation | in | They are part of the page, and F2 hides them today. |
| One agent, New agent | in (Q3) | Every row of Agents opens one. They share the head and the fields. |
| Delete dialogs of an agent and an automation | in, small | Buttons get 44px and stand side by side. Words do not change. |
| Work Item thread | in part 1 | It already has the new look. Only its back arrow changes (12). |
| Work Item's own page `/items/ID` | out | Part 1 left it out. With Q2 a, no row of these pages opens it. |
| Run page `/runs/ID` | out | Part 1 left it out. The Runs tab of an agent still opens it, in the old look. |
| Lessons, Definition and the other Configure pages | out | Part 1 left them out. "Edit lessons" and "Add repository" open them. |
| New work dialog | out | It is shared with every page. Run now opens it for an automation without a schedule. |

## Technical design

### New shared parts

| File | Content |
|---|---|
| `web/app/phone-page.tsx` | `PhoneHead` (label or back link, main line, note, one action), `PhoneState`, `PhoneSkeleton`, `SaveBar` |
| `web/styles/phone-pages.css` | their styles and the rows of the three pages, all inside `@variant max-drawer`; import it in `web/style.css` after `phone.css` |

```tsx
export function PhoneHead(props: {
  label: string;
  /** Set on a page one tap deeper: the label is then this link, and `main` the h1. */
  back?: ReactNode;
  main?: ReactNode;
  note?: ReactNode;
  action?: ReactNode;
}): ReactNode;
```

- `PhoneHead` stands inside `main` and leaves its padding with negative margins,
  so the shell does not change.
- The row of choices reuses the look of `.thread-filter` and `Segmented`. Give the
  shared rules a second selector. Do not copy them.
- `.phone-header::after` draws the sheet's corners. Hide it when a `PhoneHead` is
  on the page, as for `.thread-filter`, and draw the corners under the head.
- `SaveBar` registers with `useDocked`. Toasts and the page's bottom padding then
  clear it without other work. Place it at `--nav-dock` plus `--keyboard-inset`.
- Rows reuse `.phone-row`, `.phone-disc`, `.phone-row-facts` and `.thread-tag`.
- Letter discs reuse `AGENT_TILE` from `web/app/sidebar.tsx`.
- Use `usePhone()` only where the markup differs. Each route renders its desktop
  tree unchanged when `usePhone()` is false.

### Pure functions

Each has a unit test beside it with every shown and hidden case.

| File | Function | Decides |
|---|---|---|
| `web/features/activity/phone-activity.ts` | `activityHead(summary)` | main line and note |
| | `itemFacts(item, now)` | the facts line |
| | `numberNotes(section)` | the texts of "About these numbers" |
| | `activityState({ loaded, failed, items, shown, repositories })` | loading, failed, no work, no repository, no match, or list; and the hint above a list |
| `web/features/automations/phone-automations.ts` | `automationsHead(automations)` | "4 of 9 on" |
| | `automationFacts(automation)` | the line in behavior 24 |
| | `triggerIcon(provider)` | github `git-pull-request`, schedule `clock`, slack `hash`, telegram `message-circle`, else `zap` |
| | `showList({ phone, paneOpen })` | the list, or the details in its place |
| | `closeBy({ openedAt, now })` | step back, or replace the entry |
| `web/app/phone-page.ts` | `headAction({ empty })` | the pill, or nothing (30) |
| | `showSaveBar({ phone, dirty })` | the bar |
| `web/features/threads/thread-back.ts` | `threadBack(state)` | back to Threads, Activity or Automations |

### Opening an automation (F2)

- `selected` and `creating` stay in the component's state. On desktop nothing
  changes, the address included.
- On a phone, opening pushes one history entry: `navigate({ to: ".", search:
  (prev) => prev, state: { pane: true }, resetScroll: false })`.
- When the pane is open and the current entry has no `pane` state, the pane
  closes. That one rule covers the browser's Back and the navigation's
  Automations.
- New work, opened from the header, adds an entry of its own. `useOpenNewWork`
  and `setNewWork` in `shell.tsx` must pass `state: true`, which keeps the
  entry's state. Else the pane would close and drop unsaved text.
- The back link, Escape, Cancel and a delete close the pane by `closeBy`: with
  `history.back()` if the current entry is the one that opening pushed
  (compare the router's `__TSR_index`), else by replacing the current entry with
  one without `pane`.
- After Create automation, the new automation's details take the same entry.
- On mount, an entry that still has `pane` (a reload) is replaced by one without
  it, because nothing is open.
- Growing past 900px while open keeps the pane open beside the list.
- Keep the list's `scrollY` in a ref at opening, and restore it at closing.
- The dialog stays `modal={false}`. The list is not rendered while the pane is
  open on a phone, so nothing behind it takes focus.
- Leaving with unsaved text drops it, as Close does today.

### The thread's back arrow (Q2)

- Rows link with `state={{ from: "activity" }}` or `"automations"`, on a phone
  only. Desktop links keep `/items/$itemId`.
- `PhoneThreadHeader` takes its target and its name from `threadBack`. An unknown
  or missing value means Threads.
- The state also holds that page's search: `{ from, search }`. The arrow is a
  link to that page with that search. It does not call `history.back()`, because
  a dialog in the thread can add entries. `state: true` (above) carries `from`
  over them.
- The router restores no scroll position. Opening a row therefore stores the
  page's `scrollY` and, on Activity, its folded stages in a module-level map by
  factory and page. The page reads and clears them once, when it mounts on a
  phone. This serves the arrow and the browser's Back.
- After a reload of the thread, the arrow and the filter still work. The page then
  opens at its top.

### Agents' own loading and error states

- `web/routes/f.$slug.agents.index.tsx` and `f.$slug.agents.$name.tsx` get their
  own `pendingComponent` and `errorComponent`. They render the phone states when
  `usePhone()` is true, and `Pending` and `RouteError` when it is false.

### Tokens and `DESIGN.md`

Reused: every phone colour, `phone-sheet`, `phone-filter`, `phone-inset`,
`phone-disc`, `touch`, `drum`, the phone type roles and `--duration-panel`.
No new colour and no new type size.

| New token | Value | Why |
|---|---|---|
| `--spacing-switch` | 46px | a switch's width on a phone; its height is `pill` |
| `--spacing-phone-field` | 48px | the least height of a field |
| `--spacing-phone-action` | 44px | buttons on the sheet |

Phone rules to add. Approving this Spec approves them.

| Rule today | Wording to add |
|---|---|
| **Primary** (violet as a surface) | "`phone-field` also fills the page head of Activity, Agents and Automations and of the pages one tap below them." |
| **The One Violet Fill Rule** | "Other actions on the field are outlined pills with a word: a hairline in `on-phone-field-muted`, filled with `phone-field-selected` only while pressed. A switch that is on fills with `phone-accent`: it is a state, not an action. An agent's letter disc is not an action." |
| **Display Font** | "It also carries a page head's main line and a state's title (`phone-status`), section names and their values (`phone-heading`), and stage names (`phone-day`)." |
| **D13** (Activity: outcomes first) | "On a phone the Work Items come first, and the outcomes are rows below them." |
| **Agents** (tile) | "On a phone an agent is a letter disc in its `agent-*` colour, on Agents and Activity as in a thread." |
| **Foreman status card** (the drum) | "A still drum of two rings also marks an empty, failed or unmatched page. It is decoration, hidden from screen readers, and it never moves. Its rings count nothing." |
| **Fields** | "On a phone a field is at least `phone-field` high, in `phone-message`, with a `phone-composer-line` edge." |

The amber rules do not change. "Needs you" tags on Activity keep an amber text
and edge. No new solid amber appears.

### Data

Everything comes from `GET /items`, `/agents`, `/agents/:name`, `/automations`
and `/status`, as today. These ideas would need more and are **not** included:

- **O1.** A ring on Agents while an agent works. `AgentSummaryDto` has no running
  field.
- **O2.** Tapping "4 need you" to filter the list. It is a new function.
- **O3.** A warning before unsaved text is dropped. Today no page has one.

### Order of work

One PR. The head, states, rows and field styles are shared, and a half-changed
set would put old and new pages one tap apart. Commit in this order: shared
parts; Automations with F2; Activity with the thread's back arrow; Agents with
the agent's page; `DESIGN.md`; tests and evidence. If the review finds the PR too
large, the agent's page and New agent can leave as a second PR.

## Decisions

| Decision | Options | Chosen | Why |
|---|---|---|---|
| What opens a page | a large title; a drum chart of the stages; a sentence on the field | a sentence | It answers "how is it now?" and mirrors the status card's three lines. A chart takes height, and `DESIGN.md` forbids a row of figures that leads the page. |
| Order on Activity | outcomes first; Work Items first; two inner tabs | Work Items first | They change daily. Tabs would hide the results. |
| Foreman on Agents | a first row; the violet field | the field | It shows the tree without lines, which cost 32px of width. |
| Automation details | under the list; a full-screen layer; in place of the list | in place of the list | Same shape as an agent's page. A layer needs its own scrolling, dock and keyboard rules. |
| Browser Back closes details | URL parameter; history state; not at all | history state | A URL parameter changes the desktop's address. "Not at all" would leave the page by surprise. |
| Agent discs on Activity | today's soft icon tile; letter disc | letter disc | One colour per agent across thread, Agents and Activity. The soft amber tile of triage and spec looks like "waits on you". |
| Save on an agent's page | at the top; docked | docked | The prompt is long. The top is out of view while typing. |
| Order of automations | on first; server's order | server's order | A switched row must not jump away under the finger. |
| Loading | moving shimmer; still rows | still rows | `DESIGN.md` allows no other loop. |

## Assumptions

- **A1.** UI words stay English, as in part 1. New words are only: "Try again" and
  "Show all" on Activity, "Trying…", "About these numbers", "Unsaved changes",
  "N need you", "N of M on", "Agents unavailable", "Agent unavailable", "Automations unavailable", "No
  match", "Writes a new file in automations/." and the sentence of the empty
  Automations page: "A schedule, a GitHub label or a message can create a work
  item here."
- **A2.** Dates keep today's UTC format.
- **A3.** Changed controls have a touch area of at least 40 by 40px. Text links
  inside a sentence are not counted.
- **A4.** On tablets below 900px, rows and forms stay at most `--spacing-message`
  (680px) wide and centred, as messages do.
- **A5.** The "Settings" intake switches on the Configure page keep their look.
  They share `AutomationSwitch`, so scope the phone size to this page.

## Out of scope

- Every page marked "out" above, O1 to O3, and any server change.
- Any desktop change, `DESIGN.md`'s desktop rules included.
- Fixing `title`-only texts on desktop.

## Validation criteria

Commands: `npm run ci:checks`, then `npx playwright test`. New Playwright tests go
in `tests/phone-pages.spec.ts` and reuse `tests/phone.ts`. "Both sizes" means 390
by 844 and 360 by 640. Tests that write definition files snapshot every file they
touch and restore all of them in `finally`.

### No horizontal scroll

- [ ] **V1.** "no phone page scrolls sideways" at both sizes: Activity, Agents, an
  agent (all four tabs), New agent, Automations, an automation, New automation,
  and every state in the table. Fixtures, by a stubbed response where the store
  cannot hold them: a 200 character title with a 120 character word, 63 character
  names, a 200 character display name, a 2000 character description, a 100
  character model, a 255 character cron, five triggers on one automation, six
  chips on one item, costs of $12345.67 and counts of 9999. The test scrolls each
  row into view, sets `scrollLeft` to 1000, reads back 0, and checks `scrollWidth
  <= clientWidth`.
- [ ] **V2.** In the same test, every choice under the head is whole (`scrollWidth
  <= clientWidth`), and no head pill overlaps its label.

### Every action, clicked

Each test clicks an enabled control at 390 by 844 and checks the result.

- [ ] **V3.** "Activity filters": click each of the five sources, and check the URL
  and the rows. Click Hide complete on and off. Choose a source without items, see
  "No match", click Show all, and see every item again.
- [ ] **V4.** "Activity list": fold and unfold a stage. Click a chip with a URL and
  check the address it opens. Unfold each "About these numbers" and "Why this
  lesson exists". Show all lessons, and fewer. Edit lessons opens Lessons.
- [ ] **V5.** "Agents": open the Foreman from the head, go back, open another agent
  from its row, go back, open New agent, Cancel.
- [ ] **V6.** "one agent": open each tab. No bar shows before a change. Edit the
  prompt, Discard, and see the old text. Edit again, Save changes, then edit and
  save a second time without a wait: no 409. Reload, and see the second text.
  Change each control on Settings, save, reload and check. Force a conflict, and
  click Reload. Open a run and an automation's entry as today.
- [ ] **V7.** "create and delete": create an agent, delete it (Keep agent first,
  then Delete agent). The same for an automation. Check the files.
- [ ] **V8.** "Automations": switch one off and on in the list, and check that no
  details open and that the file changed. Open details from the row. Change name,
  each trigger kind and Starts with; Save; Discard. Save instructions twice
  without a wait: no 409. Reload, and check the saved values. Switch Enabled off:
  Run now is disabled and the sentence shows. Run now creates a Work Item for a
  schedule, and opens New work for an event. Force a conflict, and click Reload.
- [ ] **V9.** (Q2) "thread and back": filter Activity, scroll, open an item. The
  thread shows, and its arrow is named "Back to Activity". Click it: the filter,
  the unfolded Complete stage and the scroll position are back. Repeat with the
  browser's Back, after New work was opened and closed in the thread, and from
  Recent items. After a reload of the thread, the arrow returns to the same
  filter. From Threads the name is "Back to
  Threads".
- [ ] **V10.** "details open where the Operator looks" (F2): scroll to the last
  automation, tap it at 360 by 640. Its name is inside the viewport, and the list
  is not on the page. Close with the back link, Escape, the browser's Back and the
  navigation's Automations, one by one. Each time the URL is still Automations,
  the row is in view, and its name has focus. New automation passes the same test. With unsaved text in
  the details, open and close New work from the header: the details and the text
  are still there, and the back link then closes them.
- [ ] **V11.** "first Work Item" (F1): with outcomes, scores and lessons present,
  the first item's title is inside the first 360px at 390 by 844.

### States

- [ ] **V12.** One Playwright test per row of the state table, by a held, failed or
  empty response. Each checks the words and role. Each clicks the state's button
  and checks its result: Try again and Retry load the page after the response is
  repaired.
- [ ] **V13.** A failed refresh keeps the loaded list on screen on all three pages.
- [ ] **V14.** `document.getAnimations()` holds no running looped animation in any
  state.
- [ ] **V15.** Unit tests cover every function in "Pure functions": 0, 1 and
  several for each count, every branch of behavior 24, and every shown and hidden
  case. No show or hide condition of this change stays inside a `.tsx` file.

### Nothing covers anything

- [ ] **V16.** "stacking" at 360 by 640: an agent with unsaved changes and three
  toasts. Header, bar, navigation and newest toast do not overlap. Click Save
  changes while a toast is still visible. The same with the viewport 300px
  shorter and the prompt focused: the bar is whole and the navigation is hidden.
- [ ] **V17.** The last row of each page and the last button of each form scroll
  fully above the dock, with and without toasts.
- [ ] **V18.** Every changed control has a touch area of at least 40 by 40px,
  checked with `elementFromPoint` at its edges. Every field's font is at least
  16px.

### Desktop does not change

- [ ] **V19.** As part 1's V23: screenshots before and after, at 1440 by 900 and
  900 by 800, in both themes, with long-content fixtures and masked times. Pages:
  Activity, Agents, an agent's four tabs, New agent, Automations with no pane, with
  details and with New automation, a Work Item thread, Settings (it shares the
  switch), and every state in the table. The images are pixel-identical. The PR
  states the count of pairs and the differing pixels of each.
- [ ] **V20.** At 1440 by 900, opening an automation adds no history entry and does
  not change the address, and an Activity row still opens `/items/ID`. At 900px no
  `PhoneHead` is on the page. At 899px it is.

### Look and rules

- [ ] **V21.** Before and after screenshots at 390px, in light and dark, of every
  screen in "Mockups", with the mockup beside each. Add a video of opening an
  automation, switching it, saving and going back. All of it goes into the PR, not
  into the repository. The PR lists each deliberate difference.
- [ ] **V22.** Text contrast is at least 4.5:1 in both themes on every changed
  screen. Field edges, pill edges, switches and focus rings have at least 3:1.
- [ ] **V23.** Part 1's "amber" test passes unchanged with an item that needs the
  Operator on Activity.
- [ ] **V24.** `npm run check` passes. New tokens have equal values in `tokens.css`
  and `DESIGN.md`. Each wording of "Tokens and `DESIGN.md`" is in `DESIGN.md`.
- [ ] **V25.** The PR lists each existing test it changed, and why. Expected:
  phone steps in `tests/shell.spec.ts`, `tests/empty-states.spec.ts` and
  `tests/mobile.spec.ts`. Tests at 1440px do not change.
