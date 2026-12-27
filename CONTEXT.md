# Nakara

A self-hosted software factory: requests come in as **Work Items** and leave as reviewed **Pull Requests** that are merged once a human confirms. It follows the concepts of Warp Factories.

## Language

### Factories and definitions

**Factory**:
A named unit that owns a set of repositories and turns their requests into pull requests.
_Avoid_: Project, workspace, pipeline

**Factory Name**:
The display name of a **Factory**; renaming changes only this.

**Factory Slug**:
The permanent identifier of a **Factory** in its URLs.

**Factory Label**:
The GitHub label (`factory:<alias>`) that routes an issue to a **Factory**; it does not change on rename.
_Avoid_: Alias (the definition format's spelling of it)

**Definition**:
The files (`factory.yaml`, agents, automations) that describe what a **Factory** does.
_Avoid_: Config, factory config

**Managed Definition**:
A **Definition** that Nakara stores and versions itself.
_Avoid_: Local definition

**Repository Definition**:
A **Definition** kept in a folder of one of the **Factory**'s own repositories.

**Meta Repository**:
The one repository of a **Factory**, marked by the **Operator**, whose folder holds the **Factory**'s other repositories as separate clones and whose instructions apply to all of them.
_Avoid_: Monorepo (one repository with many packages), parent repo, root repo

**Repository Rules**:
What a **Definition** says about working in one repository: its base branch, its branch name format and its setup.
_Avoid_: Repo config, conventions, repository profile

**Rules Proposal**:
The **Meta Repository** and **Repository Rules** that a read-only **Run** suggests for a **Factory**, each with its evidence; branch rules with strong evidence apply at once and can be undone, and the rest waits for the **Operator**'s approval. The **Foreman** can add a rule to it during a **Work Item**; that one always waits.
_Avoid_: Detection, scan result

**Agent**:
A named worker in a **Definition**, with one **Agent Type** and one **Harness**.
_Avoid_: Bot, worker, role

**Agent Type**:
The kind of job an **Agent** does: foreman, triage, spec, implement, review, verify or custom.

**Foreman**:
The **Agent** that decides the next step of a **Work Item**, acting only through factory actions.
_Avoid_: Orchestrator (that is the Nakara process that applies **Policy**), manager, coordinator

**Harness**:
The coding CLI an **Agent** runs on (Claude Code, Qwen, Codex, Pi).
_Avoid_: Runtime, backend, provider

**Fallback**:
The **Harnesses** a fresh **Run** moves to, in order, when its own **Harness** hits a rate or usage limit. Not the default **Harness** (`HARNESS_DEFAULT`), which an **Agent** uses when its definition names none.
_Avoid_: Backup harness, failover

**Runner**:
Where an **Agent**'s **Runs** execute: a throwaway sandbox container, or the host as the **Operator** (no sandbox).
_Avoid_: Executor, environment

**Automation**:
A **Definition** entry that acts when its **Trigger** fires. Its action says how: `work_item` (the default) creates a **Work Item**; `conversation` starts a **Conversation** where the **Foreman** posts first, read-only, and offers a **Work Item** if one is needed; `report` posts the all-factories report to Home.

**Trigger**:
The external event or schedule that fires an **Automation**.

**Template**:
A starting **Definition** that the New factory wizard or scaffolder copies.

### Work

**Work Item**:
One request moving through a **Factory**, from intake to a merged or closed pull request.
_Avoid_: Task, ticket, job, issue

**Tracking Issue**:
The GitHub issue that records a **Work Item** for people outside Nakara.
_Avoid_: calling the issue a "work item"

**Intake**:
The way a **Work Item** arrives: manual, GitHub label, schedule, Telegram, Slack, MCP (an Operator's MCP client with an Access Token, #242), or made from a **Conversation**.

**Stage**:
Where a **Work Item** is in the flow: intake, triage, planning, building, reviewing, handoff, complete or cancelled.

**Blueprint**:
A factory's **Stages** and the moves between them that the **Foreman** is designed to make, with how often each move and each stage's **Agent Runs** were recorded.

**Status**:
Whether a **Work Item** can progress: active, waiting, paused or done.
_Avoid_: using "state" for this

**Waiting**:
The **Status** of a **Work Item** that needs a human's input or decision to continue, including one with nothing in progress.
_Avoid_: Blocked, stalled

**Paused**:
The **Status** of a **Work Item** the factory stopped because it hit a safety limit, such as its **Budget**.
The Operator can also pause a **Factory**, which stops its **Work Items** from starting **Runs**: running work finishes, and new **Work Items** wait in Intake until the Operator resumes it.
_Avoid_: Suspended, halted

**Spec**:
The written plan for a **Work Item**, committed to one of its **Pull Requests**, that a human must approve before implementation.
_Avoid_: Design doc, plan, spec PR

**Spec rule**:
Whether a **Factory** writes a **Spec** before code: always, when asked (the **Work Item** asks for one, or the **Foreman** decides) or never. A **Work Item** copies its factory's rule when it is created. Under always, neither implement nor the **Handoff** proceeds until a **Spec** is approved; a factory whose definition has no SPEC agent cannot meet that, so Settings warns and the **Foreman** is told to ask the human.

**Pull Request**:
The one pull request that carries a **Work Item**'s change to one repository, first as a draft and later ready for a human to merge.
_Avoid_: PR as a separate "spec PR" and "implementation PR"

**Merge Order**:
The order in which the **Operator** confirms the merges of a **Work Item**'s **Pull Requests**, suggested by the **Foreman** and changeable by the **Operator**.

**Event**:
A fact recorded on a **Work Item** that wakes the **Foreman**.

**Foreman Turn**:
One wake-up of the **Foreman** that handles the pending **Events** of a **Work Item**.

**Run**:
One execution of an **Agent**: a **Foreman Turn** or an **Agent Run** for a **Work Item**, or a **Conversation Turn** for a **Conversation**.

**Agent Run**:
A **Run** of a non-foreman **Agent** dispatched by the **Foreman**.

**Follow-up**:
A new **Agent Run** that continues an earlier one in the same agent session.
_Avoid_: Rerun

**Retry**:
The operator's **Follow-up** of a failed **Agent Run**.

**Revision**:
A **Follow-up** that fixes what a **Review** asked to change.

**Push-only Follow-up**:
A **Follow-up**, offered once after a **Handoff** is refused because the work is not on the **Pull Request**, that only pushes it; it is not a **Revision**.

**Review**:
An **Agent Run** that judges a pull request and states a **Review Verdict**.

**Review Verdict**:
The result of a **Review**: accepted, revision needed, or human decision needed.

**Verification**:
An **Agent Run** that proves a change works by running it, without stating a **Review Verdict**.
_Avoid_: using "review" for this

**Scorer**:
A judge in the **Definition** that grades a sampled share of some **Agents**' succeeded **Agent Runs** against its rubric, with one of its labels; a label's score at or above the passing score passes.
_Avoid_: evaluator, grader

**Score Run**:
A **Run** that Nakara starts, never the **Foreman**, in which a **Scorer** judges one **Agent Run**. It is read-only; its result is a score, not an **Event**, and it does not count toward the **Work Item**'s run limit, though its cost counts toward the **Budget**.

**Budget**:
The spending cap of a **Work Item**, failed **Runs** included.

**Daily Budget**:
The spending cap of a **Factory** per UTC day, failed **Runs** included: at the cap it starts no new **Run** until 00:00 UTC, as when it is paused. A **Run** counts toward the day it ended.
_Avoid_: daily limit, quota

**Policy**:
The rules in code that allow or refuse every **Foreman** action.
_Avoid_: Guardrail (as a noun for a single rule, use "policy rule")

**Handoff**:
The **Stage** where the factory has marked every **Pull Request** of the **Work Item** ready and the **Foreman** asks the **Operator** to confirm each merge; a human may also merge or close them on GitHub.

**Handoff Gate**:
The conditions every **Pull Request** of a **Work Item** must meet before **Handoff**: the work is pushed to it, it targets its repository's base branch, its CI passes, and any checks its factory adds (Review accepted, Verification passed).
_Avoid_: CI gate, merge gate

### Humans

**Operator**:
The one person who runs a Nakara instance and the only one allowed to use its web UI and API.
_Avoid_: Admin, owner, user

**Requester**:
The human accountable for a **Work Item**, who answers its **Questions** and reviews its **Pull Request**.
_Avoid_: Author, reporter, user

**Reporter**:
The person who wrote a **Tracking Issue**; not necessarily the **Requester**.

**Inbox**:
The list of things a human must act on across all **Factories**.

**Approval**:
A decision a **Work Item** waits on: a **Spec** to approve or a **Question** to answer.

**Question**:
An **Approval** in which the **Foreman** asks a human for information.

**Message**:
A line in the thread of a **Work Item** or in a **Conversation**, written by the factory, an **Agent** or a human.

### Conversations

**Conversation**:
A talk between the **Operator** and one or more **Foremen** that is not a **Work Item**: read-only, in one **Factory** or in **Home**, and able to become **Work Items**.
_Avoid_: Chat, DM, channel, session

**Conversation Turn**:
A **Run** in which a **Foreman** answers a **Conversation** with read-only tools; it handles no **Events**, takes no factory action and has no **Budget** of its own, but counts toward its **Factory**'s **Daily Budget**.
_Avoid_: Chat turn, reply run

**Offered Action**:
Something a **Foreman** proposes to do to what exists (archive or delete **Conversations**, message, retry, stop or cancel a **Work Item**, raise its **Budget**), shown as a button on its answer. Nothing happens until the **Operator** presses it; then Nakara does it, not the **Foreman**.
_Avoid_: Command, suggestion, action (alone: that is a **Foreman**'s move in a **Work Item**)

**Connector**:
An MCP server of a **Factory** marked for **Conversations**: a **Conversation Turn** reads through it, offered only the tools its server marks read-only, after the **Operator** approves it as any **Definition** change.
_Avoid_: Integration, app, plugin

**Home**:
The place for **Conversations** across **Factories** and for the daily digest; it belongs to no **Factory**.
_Avoid_: Workspace channel, general

**Mention**:
An `@name` in a **Message** that routes it: in a **Conversation** to the named **Factory**'s **Foreman**, in a **Work Item** to one of its own **Factory**'s **Agents** through the **Foreman** and **Policy**.
_Avoid_: Ping, tag

**Report**:
A summary of what **Factories** did and what waits on the **Operator**, built from their data without a **Run**.
_Avoid_: Digest (that is the scheduled **Report** posted to **Home**), summary

**Linked Work Item**:
A **Work Item** that waits for one or more other **Work Items**, possibly in other **Factories**, and starts no **Run** until all **Pull Requests** of every one of them merge.
_Avoid_: Dependency, sub-task, blocked item

## Relationships

- A **Factory** has exactly one **Definition** and owns one or more repositories; a repository belongs to at most one **Factory**
- A **Factory** has at most one **Meta Repository**; its other repositories sit inside that one's folder
- A **Definition** has exactly one **Foreman** and zero or more other **Agents** and **Automations**
- A **Work Item** has zero or one **Tracking Issue**
- A **Work Item** targets one or more repositories of its **Factory** and has at most one **Pull Request** in each; work across two **Factories** is two **Work Items**
- A **Work Item** has one **Budget**, however many repositories it targets, and each **Review** judges all its **Pull Requests** together
- A **Work Item** belongs to exactly one **Factory** and has many **Events**, **Runs**, **Messages** and **Approvals**
- A **Conversation** belongs to one **Factory** or to **Home**, and has many **Messages** and **Conversation Turns**
- A **Conversation** may become zero or more **Work Items**; each such **Work Item** links back to it, carries the **Conversation**'s transcript to its first **Foreman Turn**, and shows live in the **Conversation**
- The **Operator** can permanently delete an archived **Conversation**; its **Messages**, attachments and **Conversation Turns** go with it, and its **Work Items** stay without the link back
- A **Conversation Turn** belongs to exactly one **Foreman**; a **Conversation** with **Mentions** of two **Factories** gets one turn from each **Foreman**, each billed to its own **Factory**
- A **Work Item** waits for any number of other **Work Items**; the waits never form a cycle. **Work Items** that do not wait for each other run at the same time, within the concurrency limit and the **Daily Budget**
- A **Linked Work Item** starts when all **Pull Requests** of every **Work Item** it waits for merge; for each one that closes without merging, it asks the **Operator** to go on without that one or cancel it, and starts no **Agent Run** until then
- An **Event** is handled by exactly one **Foreman Turn**; a **Foreman Turn** may dispatch **Agent Runs**
- An **Agent Run**'s report is an **Event** that wakes the next **Foreman Turn**
- A **Scorer** samples each succeeded **Agent Run** of its **Agents** at most once; a sampled one gets one **Score Run**
- A **Work Item** gets a capped number of **Reviews** (one by default) and **Revisions**; a review run that is stopped or fails before stating a **Review Verdict** is not a **Review** and does not count
- A **Work Item** reaches complete only after all its **Pull Requests** are merged; one without a **Pull Request** completes with a summary

## Example dialogue

> **Dev:** "When a **Review** says revision needed, does the **Foreman** dispatch a fresh implement **Agent Run**?"
> **Domain expert:** "No — it sends a **Follow-up** to the same implement session, and that counts as a **Revision**. A **Follow-up** after a restart is not a **Revision**."
> **Dev:** "And if the **Budget** runs out mid-**Revision**?"
> **Domain expert:** "The **Work Item** is paused and shows up in the **Inbox**; nothing merges on its own."

## Flagged ambiguities

- "at most one **Pull Request**" was the rule for a whole **Work Item** — resolved by ADR-0008: at most one per repository. Until `docs/specs/meta-repositories.md` is built, the code still holds one repository layout side by side and one **Pull Request** per **Work Item**.

- "conversation" named the time-ordered thread of a **Work Item** in the UI (`conversation.tsx`) before **Conversation** existed — resolved: that is the **Work Item**'s thread; **Conversation** is only the read-only talk with a **Foreman**.

- "task" appears in the `complete_task` action but means **Work Item** — resolved: use **Work Item**.
- "role" is used both for **Agent Type** and for foreman-vs-agent on a **Run** — resolved: **Agent Type** for the job; "role" only in code.
- "handoff" is both a **Stage** and a **Foreman** action — resolved: the action moves the **Work Item** to the **Handoff** stage, and only when CI passes.
- "stopped" vs "cancelled" — resolved: a stopped **Run** is a cancelled **Run** ended by the operator; metrics report it separately.
- The Warp-derived agent prompts called the **Foreman** "the orchestrator" and the **Tracking Issue** "the work item" — resolved: the bundled definition now uses **Foreman** and **Tracking Issue**.
- "requester" was the issue author for GitHub intake and the string "schedule" for scheduled work — resolved: the **Requester** is whoever applied the **Factory Label**, and scheduled work has none.
- "Harness" `claude` and `claude-code` name the same CLI — resolved: one **Harness**, two spellings in the definition format.
- "spec PR" in the UI suggested a second pull request — resolved: the **Spec** lives in a **Pull Request** that also carries the change; the UI labels its link "Spec". When an implement run opens its own PR anyway, the UI still shows both links, as a tolerated deviation.
