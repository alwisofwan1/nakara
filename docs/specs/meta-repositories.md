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
- Other repositories are placed inside the **Meta Repository**'s folder, and **Agents** start there.
- Layout and branches are copied to the **Work Item** when it starts.
- A setup failure is shown to the **Agent** and on the **Work Item** page.
- Handoff is refused while the **Pull Request** targets the wrong base branch.
- When a branch name format needs a value that is missing, Nakara asks before implementation.

Done when:

- [ ] A **Work Item** for one inner repository starts from its configured base branch, and its **Pull Request** targets it.
- [ ] Only that repository and the **Meta Repository** are cloned.
- [ ] An **Agent** on each supported **Harness** gets the **Meta Repository**'s instructions, and none of its hooks run.
- [ ] `git status` in the **Meta Repository** does not list the inner clones, even when its `.gitignore` does not name them.
- [ ] Two repositories with the same name load with a clear error or separate folders.
- [ ] A **Work Item** made before the upgrade finishes with its old layout.
- [ ] A **Factory** without rules passes the existing tests unchanged.

## Stage 2: Rules Proposal

- A read-only **Run** reads documents, CI files and merged pull requests, and returns rules with evidence for each.
- It runs when repositories are added and when the **Operator** presses **Check again**. Its cost is shown and counts toward the **Daily Budget**.
- The **Operator** edits, approves or refuses each rule. Approved rules go through the normal **Definition** write.

Done when:

- [ ] Nothing changes in `factory.yaml` before approval.
- [ ] A rule without evidence is shown as unknown, not guessed.
- [ ] Text in a repository cannot approve a rule or add a repository.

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

## Safety points to solve

- **Adding a repository to a running item.** The **Meta Repository**'s folder is writable by **Agents** by then. A symlink there could send a new clone elsewhere on the host. Nakara must refuse to follow one (ADR-0003).
- **Changed files are hostile data.** Host git still never runs in an **Agent**'s clone, inner ones included.
- **Hooks.** Check for each **Harness** how to load instructions and skills with hooks off, before Stage 1 is designed in detail.
- **A path taken.** If the **Meta Repository** tracks a file or folder where an inner clone goes, stop with a clear error.

## Not in this plan

- Git submodules.
- Best-of-N across repositories.
- One **Work Item** across two **Factories**.
