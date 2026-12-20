# Best-of-N implement (#23, Phase 5)

> **Status: APPROVED by the Operator (2026-12-20).** The proposed answer to
> each [open question](#open-questions) (Q1–Q5) stands as the decision: up to
> 4 attempts (default 1); the review agent picks in a separate PICK run; the
> Operator may override until the winner continues; each attempt's cap is the
> remaining budget ÷ attempts still running; same agent, harness and model.

## Summary

The last open item of the roadmap (#23, Phase 5). Codex cloud's
`--attempts` and pstack's `/arena` run the same task several times and keep
the best result. In Nakara, the first implement of a Work Item can run as
**N attempts**:

- each in its own clone, on its own branch;
- each verified on its own head;
- a **pick** run compares them and chooses one;
- the chosen attempt opens the draft PR and carries on as today (review,
  revisions, gate, human merge);
- the other attempts' branches and clones are deleted.

Phase 2 (outcome metrics, scorers) makes the gain measurable. Activity splits
the outcomes of items with attempts from those without, and the Item page
shows each attempt, its cost and why the pick chose it.

Three slices, three PRs:

1. **Attempts run.** A factory setting and a per-item choice; the first
   implement dispatch makes N runs in N clones on N branches; each is
   verified.
2. **The pick.** A read-only pick run compares the attempts. The winner opens
   the draft PR in its own session, and the losers are cleaned up.
3. **Seen and measured.** An Attempts card on the Item page, and outcomes
   split by attempts on Activity.

## How the area works today

- **One of everything per item.** Each item has:
  - one workspace `item-<id>/<repo>` (`src/runner/workspace.ts:79-88,
    300-309`), shared by every run;
  - one branch, named by the prompt (`nakara/<id>-<slug>`,
    `prompts.ts:161`), which the **agent** creates and pushes;
  - one PR, which the agent opens (`gh pr create --draft`), stored as
    `work_items.pr_url`.

  Verify, CI and gate state are kv keys per item.
- **Dispatch.** The Foreman's `dispatch_agent` → Policy → `createRun`
  (`action-applier.ts:203-244`). Policy allows a fresh IMPLEMENT only before
  any review or failure. After that, revisions are `follow_up`s to the
  agent's latest session (`policy.ts:531-556`).
- **Verify** runs the PR repo's `verify` commands on the PR head on GitHub,
  in a container, after an implement report (`agent-runner.ts:537-555`,
  `src/runner/verify.ts`). Review and Handoff are refused while it fails.
- **Scorers** judge one run's report on a sampled share (`score.ts`);
  `implement-proof` judges evidence, not quality.
- **Limits.** Per item: `maxRuns` (50) and `budgetUsd` ($15), with each run's
  claude `maxBudgetUsd` set to the remaining budget. Per factory: a daily
  budget. Across Nakara: concurrency (2).
- **Outcomes** (`readOutcomes`) cover closed items, one row each: merge rate,
  closed unmerged, revisions, cost per merged PR, median cycle time.

## Slice 1: attempts run

### Behavior

1. **Settings** gains **Implement attempts** (1 to 4, default 1), copied onto
   each new Work Item like Max reviews (ADR 0006). **New work** can set it
   for one item, and the item's Properties show it. With 1, nothing changes.
2. When the Foreman dispatches IMPLEMENT on an item with `attempts: N > 1`,
   and no attempt or PR exists yet, Nakara queues **N runs** of that agent
   with the same brief. Runs `2..N` count toward `maxRuns`, and their cost
   toward the item's budget. The Foreman's one dispatch is one action; Policy
   refuses it when N runs would pass `maxRuns`.
3. **Each attempt gets:**
   - its own clone under `item-<id>.a<k>/<repo>`, beside the item's
     directory, so no other run mounts it or its container home;
   - its own branch `nakara/<id>-<slug>-a<k>`;
   - a brief that tells it to commit, push its branch and report, and **not
     to open a PR** (the pick decides which one becomes the PR).

   Each run's claude budget cap is the remaining item budget divided by the
   attempts still running (Q4).
4. When an attempt reports, Nakara verifies **its branch head**, with the
   same commands and container as today, in its own checkout
   (`item-<id>.a<k>.verify`), and keeps the result on the attempt. An
   attempt that pushed nothing, failed, was stopped or hit a rate limit with
   no fallback is **out**. An attempt's run adds no proof screenshots and is
   not sampled by scorers: the picked attempt proves its work on the PR.
5. The Foreman is woken once, when every attempt has ended. It gets one
   `attempts_done` event listing each attempt (run, branch, verify, cost,
   report), not N `agent_report` events.

### Technical design

- Migration 034:
  - `work_items.attempts` (default 1);
  - `factory_settings.attempts`;
  - `runs.attempt`, so a fallback, resumed or retried run keeps its attempt;
  - a table `item_attempts(item_id, attempt, branch, status
    running|reported|out|picked|discarded, repo, head, verify, reason)`.
- `workspace.ts`: `itemRoot(workDir, item, k)`. `prepareWorkspace` and
  `repoPaths` take an attempt.
- `ActionApplier`: the IMPLEMENT effect fans out when `attempts > 1` and no
  attempts exist. The rest of the item's flow (the single workspace,
  `pr_url`) is untouched until the pick.
- `agent-runner`: an attempt's report records the attempt and runs
  `verifyBranch(head)`. The verify runner already checks out a SHA. The
  Foreman's event is deferred until all attempts end.

## Slice 2: the pick

### Behavior

1. When every attempt has ended and two or more have work, Nakara queues one
   **PICK** run. It runs as the factory's first REVIEW agent, read-only, with
   a compare prompt holding:
   - the request;
   - each attempt's report, verify result and cost;
   - each attempt's diff, read from its own clone (`git diff --stat` and
     `git diff origin/<default>...<head>`, clipped).

   The pick answers `Pick: a<k>`, then gives its reasons. A PICK run counts
   toward `maxRuns` and the budget, **not** toward `maxReviews` (Q2), and
   records no review verdict.
2. **Who picks in the other cases:**
   - One attempt with work: it is picked without a PICK run.
   - None: the Foreman gets `attempts_done` and the item pauses for the
     Operator ("No attempt produced a change"). After the Operator resumes,
     the implement may be dispatched again, as one run.
3. **What can be picked.** An attempt whose verify failed can be picked only
   if every attempt with work failed. A PICK run that fails, is stopped, or
   names an attempt it cannot pick falls back to the first eligible attempt,
   and the reason says so. The item never waits on a broken pick.
4. **The winner continues.** Nakara queues a follow-up in the winning run's
   session: "open a draft PR from your branch". When the winner has no
   session, the brief is included instead.
   - The winner keeps working in its own clone `item-<id>.a<k>`, because a
     harness session is tied to its working directory. Later IMPLEMENT
     dispatches and follow-ups carry the picked attempt, and the
     work-on-the-PR check reads that clone. Its prompt names the attempt's
     branch as the item's.
   - `latestAgentSession` skips the sessions of attempts that were not picked.
   - The thread gets a message: "<who> picked attempt k of N: <reason>".
5. **The others are discarded when the winner's follow-up starts.**
   - Their branches are deleted on GitHub with Nakara's `gh`. A branch that is
     already gone is not an error.
   - Their clones, homes and verify checkouts are removed.
   - Their runs, logs, reports and costs stay.
6. **The Operator can pick instead** (Q3), with
   `POST /api/items/:id/attempts/:k/pick`, until the winner's follow-up
   starts.
   - A later pick cancels the queued follow-up and picks again.
   - Once the follow-up has started, the pick is final.
   - The **Pick this one** button on the Attempts card comes in slice 3.
7. The Foreman is not woken by the pick. It hears the winner's report (the
   PR URL) as an ordinary `agent_report`, and carries on as after a single
   implement.

### Technical design

- Agent type `PICK`, like `SCORE`: no agent.md declares it, and Policy
  refuses it from the Foreman. Its run is recorded under the agent name
  `pick`.
- `src/orchestrator/attempts.ts`:
  - `endAttempt` queues the pick;
  - `pickAttempt(store, item, k, by)`, `applyPick`, `parsePick`, `eligible`;
  - `reportRun` sends a PICK run that ended early to `applyPick`.
- `AgentRunner`:
  - `pickEntries` and `pickSystemPrompt` build the PICK run's prompt;
  - `discardLosers` runs before the winner's run starts;
  - `racing()` separates an attempt that is still running from the picked
    one.
- `PrIO.deleteBranch` uses `gh api -X DELETE repos/<r>/git/refs/heads/<b>`.

## Slice 3: seen and measured

1. **Item page: an Attempts card** above Runs. Each attempt has a row:
   - status (running, out and why, picked, discarded);
   - verify, cost and diff stat (files, +/-);
   - the pick's reason, and *Pick this one* while picking is open (the
     slice 2 API).
2. **Activity:** outcomes split into **Single attempt** and **Best of N**:
   merge rate, revisions per item, cost per merged PR and median cycle time,
   each with the count of items behind it.

   Scorer pass rates are split the same way for `implement` runs. Only the
   winner counts, so a loser's report does not drag the mean.
3. A note under the split says how many closed items each side has, so a
   gain is not read from three items. It shows while either side has fewer
   than 10.

### Technical design

- Migration 035: `item_attempts.diff_stat`, which holds `git diff
  --shortstat` against the default branch, read in the attempt's clone when
  it reports.
- `ItemDetailDto.attempts` (the attempt's cost covers all of its runs,
  including the picked one's follow-ups) and `attemptsPickOpen` (`pickOpen`).
- `outcomes(factoryId, bestOfN?)` and `scores.totals(factoryId, bestOfN?)`
  filter on whether the item has attempts. `OutcomesDto.split` and
  `ScorerDto.split` are null until such an item closes or is scored.
- Scorers already judge only the picked attempt's runs: an attempt is never
  sampled while it races (slice 1).

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| Where N is set | Agent frontmatter (Codex's `--attempts`) or a factory setting copied onto the item | Factory setting plus per item | It is a cost decision, like Max reviews (ADR 0006); the definition says how an agent works, not how much to spend on one item. |
| Who opens the PR | Nakara from the winner's branch, or the winner's session | The winner's session | The PR stays the agent's work, as today, and its session holds the context for revisions. |
| Which runs fan out | Every IMPLEMENT dispatch, or the first only | The first only | Revisions answer review findings on one PR; N revisions would need N PRs. |
| Verify before the pick | Yes, or let the pick read code only | Yes | "Proven, not claimed" (Phase 3): a red attempt should not win over a green one. |

## Assumptions

- **A1.** Attempts apply to IMPLEMENT agents only. Other roles stay one run.
- **A2.** All attempts run the same agent, harness and model (Q5).
- **A3.** An item with a `repo` narrowed to one repository fans out only that
  repository. An item over several repositories fans out each attempt's
  clones together.
- **A4.** Concurrency is unchanged: attempts queue like other runs.
- **A5.** An item with a Spec runs one implement: it works on the Spec's
  branch and PR.

## Open questions

- **Q1. Maximum N.** Proposed: 4, with a default of 1.
- **Q2. Who picks.** Proposed: the REVIEW agent in a separate PICK run that
  does not use up `maxReviews`. Alternative: a scorer whose rubric compares
  attempts.
- **Q3. Operator override.** Proposed: yes, *Pick this one* until the
  winner's follow-up starts. Alternative: the pick is final.
- **Q4. Per-attempt budget.** Proposed: each attempt's cap is the remaining
  item budget ÷ attempts still running, so N attempts cannot spend the whole
  budget before the pick. Alternative: no per-attempt cap; the item budget
  stops runs when spent.
- **Q5. Diversity.** Proposed: same agent, harness and model N times. A later
  issue can mix harnesses (`attemptHarnesses`). Alternative: attempt *k* uses
  the agent's *k*-th fallback harness.

## Out of scope

- N PRs open at once, and best-of-N on revisions.
- Mixing harnesses or models across attempts (Q5).
- Best-of-N for agents other than IMPLEMENT.

## Validation criteria

### Slice 1
- With attempts 3:
  - one IMPLEMENT dispatch makes 3 runs in 3 clones;
  - each brief names its branch and says not to open a PR;
  - `maxRuns` refuses a dispatch that would pass it;
  - each report is verified on its branch head;
  - the Foreman gets one `attempts_done` after all three.
- With attempts 1, every existing test passes unchanged.

### Slice 2
- The PICK run sees the three diffs and verify results. `Pick: a2` sends the
  follow-up to a2's session, which keeps working in a2's clone.
- a1's and a3's branches are deleted and their clones removed.
- A failed-verify attempt loses to a passing one. When none pushed, the item
  pauses.
- The Operator's *Pick this one* overrides before the follow-up starts.

### Slice 3
- The Attempts card shows three rows with status, verify, cost and the reason.
- Activity shows both sides with their item counts.
