# Meta repositories: work plan

Status: decided with the Operator on 2026-12-25, not built. The decisions and their reasons are in [ADR-0008](../adr/0008-a-work-item-may-span-repositories.md). The words are in `CONTEXT.md`.

## Goal

Nakara can work on any project that is a **Meta Repository** with separate clones inside it. No rule of a particular project is in Nakara's code.

A **Factory** without a **Meta Repository** or **Repository Rules** must behave exactly as before, at every stage.

## Where the code is today

| Topic | Today | Place |
|---|---|---|
| Folders | Every repository side by side in `item-<id>/<name>`; two owners with the same name collide | `src/runner/workspace.ts` `repoPaths` |
| Base branch | Always GitHub's default branch | `ensureBareClone` |
| Branch name | Always `nakara/<id>-<title>` | `src/orchestrator/prompts.ts` `itemBranch` |
| Setup | One runner's `setupCommands` for all; a failure goes only to `setup.log` | `runSetup` |
| Repositories of an item | One, or all when none is chosen; cloned one by one | `prepareWorkspace` |
| Pull Request | One `pr_url` per **Work Item** | `src/orchestrator/pull-request-gate.ts` and more than 20 readers |
| Verify | A checkout of one repository | `src/runner/verify.ts` |

## Stage 1: Repository Rules and layout

One module holds everything Nakara knows about a repository: folder, base branch, branch name, setup and runner. Workspace, prompts, verify and Conversations read it there.

- `factory.yaml` can mark one repository as the **Meta Repository** and give each repository a base branch, a branch name format and its setup. The Settings page edits them.
- Other repositories are placed inside the **Meta Repository**'s folder. **Agents** that do the work start there; the **Foreman** and those that judge start outside.
- Layout and branches are copied to the **Work Item** when it starts.
- A setup failure is shown to the **Agent** and on the **Work Item** page.
- Handoff is refused while the **Pull Request** targets the wrong base branch.
- When a branch name format needs a value that is missing, Nakara asks before implementation.

Done when:

- [ ] A **Work Item** for one inner repository starts from its configured base branch, and its **Pull Request** targets it.
- [ ] Only that repository and the **Meta Repository** are cloned.
- [ ] An implement **Agent** on each supported **Harness** gets the **Meta Repository**'s instructions, and none of its hooks run.
- [ ] `git status` in the **Meta Repository** does not list the inner clones, even when its `.gitignore` does not name them.
- [ ] Two repositories with the same name load with a clear error or separate folders.
- [ ] A **Work Item** made before the upgrade finishes with its old layout.
- [ ] A **Factory** without rules passes the existing tests unchanged.

## Stage 2: Rules Proposal

First, looser limits for the **Foreman** (ADR-0008 rule 13, ADR-0006 rule 6):

- [x] The **Foreman** can change the repository or branch until a **Pull Request** is open, with a reason.
- [x] A merge needs the **Operator**'s click, for the commit shown. A newer commit is not merged.
- [x] A **Factory** follows the rules of its repositories on GitHub unless its Settings allow merges with admin rights.

Then the proposal:

- A read-only **Run** reads documents, CI files and merged pull requests, and returns rules with evidence for each.
- It runs when repositories are added and when the **Operator** presses **Check again**. Its cost is shown and counts toward the **Daily Budget**.
- The **Operator** edits, approves or refuses each rule. Rules go through the normal **Definition** write.

Done when:

- [x] Only branch rules with strong evidence change `factory.yaml` before approval; the **Operator** is told and can undo them in one step.
- [x] Setup commands wait for approval.
- [x] A rule without strong evidence is marked as a guess and waits for approval; the **Operator** can approve all at once.
- [x] The model and the cost limit of the check can be changed in Settings; the limit starts at $2.
- [ ] When the container lacks a tool or a site, the proposal contains the change that would fix it, ready to approve.
- [x] The **Foreman** can propose a rule during a **Work Item**.
- [x] Text in a repository cannot approve a rule or add a repository. Only merged pull requests, which Nakara counts itself, make a rule apply at once.

What building it settled:

- A check is not a **Run**: it has its own table, because a **Run** always belongs to a **Work Item** or a **Conversation**. Its cost counts toward the **Daily Budget**.
- The **Inbox** has one card per **Factory** for a check's news. Dismissing it decides nothing.
- A rule the **Foreman** proposes always waits, and changes only **Work Items** that start after its approval. Its own **Work Item** can use another branch or repository (first list above). A refused rule is not proposed again.
- What the container lacks is listed; the change that fixes it is not made yet.

Hooks: the proposal lists the project's hooks and what each one runs. The **Operator** allows them; all others stay off.

- [ ] An allowed hook runs in a container, and never on a **Runner** without one.
- [ ] A hook whose content changed does not run until it is approved again, also when an **Agent** changed it during the **Work Item**.

## Stage 3: Several Pull Requests in one Work Item

First move every read of `pr_url` behind one module, with no change in behaviour. Then let that module hold one **Pull Request** per repository.

- The **Foreman** picks repositories, and can add one later. The **Operator** can change the choice.
- One implement session, one **Review** and one **Budget** cover all of them.
- The **Handoff Gate** checks every **Pull Request**, and names the one that holds it.
- Best-of-N is refused for a **Work Item** with more than one repository.
- A **Linked Work Item** waits until all of the other's **Pull Requests** merge.
- The **Spec** goes in the first **Pull Request** of the **Merge Order**.
- When a human closes one **Pull Request** unmerged and others are open, the **Work Item** waits and the **Foreman** asks how to go on.

Done when:

- [ ] One **Work Item** opens a **Pull Request** in each of two repositories, and one **Review** reads both.
- [ ] Handoff is refused while either is not pushed, fails CI or targets the wrong branch.
- [ ] Existing **Work Items** keep their **Pull Request** after the migration.
- [ ] GitHub polling, webhooks, feedback, evidence, Inbox, Slack and Telegram handle both.

## Stage 4: Combined verify and ordered merge

- A **Factory** can list optional commands that run with every changed repository at its **Pull Request** head, in the **Meta Repository** layout.
- The **Foreman** suggests the **Merge Order**; the **Operator** can change it. One merge button is active at a time.
- After each merge Nakara checks the remaining **Pull Requests** again.

Done when:

- [ ] Two changes that pass alone and fail together are stopped before **Handoff**.
- [ ] The second merge is refused until the first is merged.
- [ ] A failure after the first merge keeps the **Work Item** open and alerts the **Operator**.

## Stage 1 design

Decided with the Operator on 2026-12-25.

### What `factory.yaml` says

```yaml
repositories:
  - owner: acme
    name: main
    meta: true # at most one
  - owner: acme
    name: api
    baseBranch: develop
    branchName: "{type:feat|fix|chore}/{ticket}-{title}"
    setup: [uv sync]
```

- Every key is optional. Without `baseBranch` it is GitHub's default branch; without `branchName`, `nakara/{id}-{title}`; without `setup`, the runner's `setupCommands`.
- `{id}` and `{title}` come from Nakara. `{type:a|b}` is a choice the **Foreman** makes. Any other name, such as `{ticket}`, is a value the **Foreman** gives. Nakara accepts it only when it appears in the request or in a human's **Message**; otherwise the **Foreman** must ask.
- `setup` runs on the same **Runner** as today, because the **Agent** uses its result there. That image must hold the tools of every repository in the **Factory**, and the runner's `egress` must allow the sites they download from. The bundled image has Node only, and its `egress` allows npm but no other package registry: a Python repository, for example, needs Python in the image and PyPI's hosts in `egress`. Prepare both before a **Factory** with such a repository starts.

### The module

One module turns the **Definition** and the chosen repositories into a plan: for each repository its folder, base branch, branch name and setup. The plan is stored on the **Work Item** when it starts. Workspace, prompts, the **Handoff Gate** and the run diff read the plan and no longer work these out themselves. A **Work Item** without a plan keeps the old layout.

`verify` commands stay outside the plan and are read live.

### Instructions with hooks off

Checked on 2026-12-25 with Claude Code 2.1.358 and Codex 0.180.0.

| Harness | Hooks off | Instructions and skills | Checked |
|---|---|---|---|
| Claude Code | `--settings '{"disableAllHooks":true}'`; wins over the project's settings | Both still load | By running it |
| Codex | `features.hooks=false` | `AGENTS.md` and `.agents/skills` load. `CLAUDE.md` needs `project_doc_fallback_filenames`. Long files are cut at `project_doc_max_bytes`, so raise it | Loading by rendering its prompt; hooks from its source only |
| Qwen | `disableAllHooks` in its settings | `QWEN.md` and `AGENTS.md` | Documentation only |
| Pi | Nakara already turns extensions off | Skills must be passed with `--skill`; context files not checked | Command help only |

- Both Claude Code and Codex stop at the git root of the folder they start in. Started in an inner repository, they do not find the **Meta Repository**'s skills, and Codex does not find its instructions either. So **Agents** start in the **Meta Repository**.
- Claude Code cannot turn off one hook and keep another. Stage 2 must find another way to run only the allowed ones.

### Who starts in the Meta Repository

Every **Agent** except the **Foreman** and those that judge work (review, verify, score, pick). Those start outside, as today, and read the instructions as data. An implement **Agent** can edit the instruction file in its clone, and must not be able to instruct its own reviewer that way.

### Slices

1. The module, with today's behaviour and no new settings.
2. Base branch, branch name and the new **Handoff Gate** condition. With several repositories whose branch names differ, the **Foreman** also names the one repository the work is in, until Stage 3 allows several PRs.
3. The **Meta Repository** layout, instructions with hooks off, and setup per repository with visible failures.

What building it settled:

- The plan keeps each repository's folder. A repository added to the **Factory** later joins the plan of a running item and keeps the item's layout.
- The second of two repositories with the same name goes in `<owner>-<name>`.
- Every folder from the item's directory down to a clone must be a real directory before Nakara writes or reads through it. One that is not stops the item.
- On a **Runner** without a container, Codex keeps the `.git` of the folder it starts in read-only, so Nakara adds that folder to its writable roots.
- A **Conversation** reads the repositories side by side.

## Safety points to solve

- **Adding a repository to a running item.** The **Meta Repository**'s folder is writable by **Agents** by then. A symlink there could send a new clone elsewhere on the host. Nakara must refuse to follow one (ADR-0003).
- **Changed files are hostile data.** Host git still never runs in an **Agent**'s clone, inner ones included.
- **A path taken.** If the **Meta Repository** tracks a file or folder where an inner clone goes, stop with a clear error.

## Not in this plan

- Git submodules.
- Best-of-N across repositories.
- One **Work Item** across two **Factories**.
