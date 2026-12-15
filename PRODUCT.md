# Product

## Register

product

## Users

**The Operator**: the one person who runs a Nakara instance and the only one allowed in its web UI
(see `CONTEXT.md`). A developer who has handed routine work to a factory of coding agents and
keeps the final say: they approve Specs, answer the Foreman's Questions, read run logs when
something looks off, and merge every Pull Request themselves.

Their context:

- **Laptop, between other work.** They open Nakara in a browser tab beside GitHub and their editor,
  glance at what waits on them, act, and leave. Sessions are minutes, not hours.
- **Phone, away from the desk.** A Telegram or Slack notification links to a Work Item; they read
  it, approve or answer, and put the phone down. They can also ask a Foreman from the chat, as
  they would a chat bot: the answer streams in, and one tap makes the Work Item it offers (#179).
  The phone is a first-class surface, not a fallback.
- **Watching a run.** Occasionally they stay on a Work Item while an agent works and follow its
  live log to judge whether to stop it, send a Follow-up, or raise a limit.

The job to be done: *keep many Work Items moving through several Factories without reading every
line the agents write, and never miss the moment one needs a human.*

Requesters and Reporters (people who label GitHub issues) never see this UI. They meet Nakara
through the Tracking Issue and the Pull Request on GitHub.

## Product Purpose

Nakara is a self-hosted software factory: requests and labelled GitHub issues go in, reviewed draft
Pull Requests come out, and a human always merges. The web UI is the Operator's desk for that
factory.

The Slack-shaped redesign (epic #28) exists because the Operator's real work is conversational:
a Work Item is a thread of agent reports, Questions, approvals and runs, and each Factory reads
like a channel. The first layout (plain sidebar, breadcrumbs, tables) made the Operator hunt for
what needed them.

Conversations (epic #140, ADR 0007) extend that shape to talk that is not yet work. The Operator
asks a Factory's Foreman a question, brainstorms or asks for a Report the way they would ask a chat
bot. The answer streams in, names the tools behind it, and changes nothing until the Operator makes
it a Work Item. The factory composer starts in this Ask mode; New work is one click away.

Success looks like:

- From any screen, the Operator can tell in under five seconds whether anything waits on them,
  and reach it in one click or one keystroke (⌘K).
- Every decision is made **in place**: approve a Spec, answer a Question, merge, or raise a limit
  from the thread itself, without a detour through another page.
- The Operator trusts what happened because the thread shows it in time order: who ran, on which
  Harness, for how long, at what cost, and with which log.
- The same work is possible on a 390px phone as on a laptop.
- The Operator can ask any Foreman about its Factory and get a streamed answer that shows what it
  read, without starting a Work Item or spending more than that answer cost.

## Brand Personality

**Calm, exact, accountable.**

- **Calm**: the factory hums in the background. Most of the screen is quiet neutral; only what
  needs the Operator is allowed to raise its voice.
- **Exact**: numbers, ids, costs and states are precise and visible (`#142`, `$3.40 of $15`,
  `opus`). Nothing is rounded into vagueness or hidden behind "AI is thinking".
- **Accountable**: the UI never claims more than the system did. Agents are workers with names and
  Harnesses, not magic. A run that failed says it failed. Inside Nakara each Agent speaks under
  its own name, so the thread shows who said what. On GitHub, the Factory keeps one voice.

Voice and tone in UI copy:

- Use the domain vocabulary of `CONTEXT.md` exactly: Work Item (never task or ticket), Foreman,
  Agent Run, Follow-up, Handoff, Operator. Capitalised as there.
- Sentence case for labels and buttons. Verbs on buttons ("Approve Spec", "Raise run limit").
- Plain statements, no exclamation marks, no emoji, no em dashes, no cheerleading
  ("Great news!"). An empty state says what is true and what to do next.
- Address the Operator as "you" ("Spec waits for your approval", "Needs you").

## Anti-references

What this must not look like:

- **The generic "AI agent platform" look**: dark mode by reflex, neon or purple glow, gradient
  text, sparkle icons, glassmorphism, "magic" language. Nakara's agents are tools on a workbench.
- **SaaS hero-metric dashboards**: big number, small label, gradient accent, a row of identical
  stat cards as the first thing on the page.
- **Jira-style ticket forms**: dense field grids, every property editable at once, status buried
  in a dropdown.
- **Chat-app theatrics**: emoji reactions, bouncing typing dots, confetti, unread counts on
  everything. Slack is the reference for *structure* (channels, threads, a composer), not for its
  social features.
- **The current first layout**: table pages behind a breadcrumb bar, where waiting work looks the
  same as finished work.

Category references, for what they do well:

- **Slack**: channel list plus thread panel, day separators, a composer with @mentions.
- **Linear**: density without clutter, keyboard-first, restrained colour, fast.
- **GitHub**: the vocabulary of PRs, checks and diffs, which the Operator already reads fluently.
- **Raycast**: the ⌘K palette as the fastest way anywhere.

## Design Principles

1. **What needs you wins the screen.** Attention (amber) is the only loud signal in the product.
   A Work Item waiting on the Operator must stand out on every surface it appears on (rail badge,
   sidebar, feed, Inbox, thread); everything else stays quiet so that it can.
2. **The thread is the record.** A Work Item reads top to bottom in time order: request, agent
   reports, runs, Questions, decisions. Nothing that happened is hidden or summarised away;
   details expand in place (run cards open to their log).
3. **Decide where you read.** Every action the Operator can take on a Work Item lives in the thread
   where they read about it, as an ask card or the composer. No hunting for a settings page.
4. **Familiar over clever.** Use the shapes people already know (Slack's channels and threads,
   GitHub's PR vocabulary, a ⌘K palette). Spend novelty only where Nakara is genuinely new.
5. **Ask first, work on purpose.** A question never starts work. Talk happens in a read-only
   Conversation; work starts only when the Operator makes a Work Item, and from then on Policy
   gates every step. A Mention reaches an Agent only through the Foreman and Policy.
6. **One product on every screen.** The phone gets the same capabilities as the laptop, re-laid
   out, never cut down. Links from Telegram, Slack and GitHub land on the same thing everywhere.

## Accessibility & Inclusion

- **WCAG 2.2 AA** in both themes. Text and meaningful controls meet **4.5:1** contrast (epic #28
  makes this an acceptance criterion); large text and non-text indicators meet 3:1.
- **Never colour alone.** Every state carries a word or an icon too: "Needs you", "Paused",
  a check or a cross on run status. Matters for colour-blind Operators and for the stage colours,
  which are close in hue for some viewers.
- **Keyboard complete.** Real buttons and links, visible focus everywhere, ⌘K / Ctrl K palette,
  Enter to send in the composer, Escape closes overlays and returns focus.
- **Screen readers.** Icon buttons are labelled; badges and counts have text equivalents
  ("3 waiting", "2 running").
- **Reduced motion.** `prefers-reduced-motion: reduce` removes all non-essential animation,
  including the live pulse.
- **Small screens.** No horizontal scroll at 390px; touch targets at least 32px.
- **Both themes are equal.** Light and dark follow the OS by default with a manual switch; neither
  is the "real" one.
