---
status: accepted
---

# A Work Item may span repositories, inside a Meta Repository

Some projects are a **Meta Repository**: one repository with shared instructions, and the real code in separate clones inside its folder. A feature there often changes several repositories at once. Nakara clones a **Factory**'s repositories side by side, starts from GitHub's default branch, and gives a **Work Item** one **Pull Request**, so such a feature had to become **Linked Work Items** that run one after the other. The second starts only after the first merges, when a wrong contract between them is already merged.

A **Work Item** may now target several repositories of its **Factory**, with at most one **Pull Request** in each. How to work in a project comes from **Repository Rules** in the **Definition**, never from code written for one project (Operator, 2026-12-25).

## Rules

1. **Rules are proposed with evidence.** A read-only **Run** reads the project's documents, CI and merged pull requests, and suggests rules with evidence. Base branches and branch name formats with strong evidence apply at once; the **Operator** is told and can undo them. Everything else, such as setup commands, which run programs, waits for the **Operator**'s approval. Rules are written to `factory.yaml`. A repository without rules works as before.
2. **The Meta Repository is the folder around the others.** **Agents** use its instructions and skills. Its hooks are off until the **Operator** turns them on (rule 12). It is also an ordinary repository, changed through its own **Pull Request**.
3. **Only what is needed is prepared.** The **Foreman** picks the repositories from those of the **Factory**, may add one later, and the **Operator** can change the choice. The **Meta Repository** is always prepared.
4. **A branch name is never guessed.** When its format needs something the request does not give, Nakara asks before implementation.
5. **One of each per Work Item:** one implement **Agent** session, one **Review** and one **Budget** for all repositories. Adding a repository does not raise the **Budget**.
6. **Handoff is for the whole Work Item.** Every **Pull Request** must pass the **Handoff Gate**. The gate's fixed part grows by one condition: the **Pull Request** targets its repository's base branch. This extends ADR-0006 rule 2 and removes nothing.
7. **The Operator confirms each merge on its own**, in the **Merge Order**. The next merge opens after the one before it is merged. ADR-0006 rule 6 stands.
8. **A part-merged Work Item stays open.** If a later **Pull Request** fails, the **Operator** gets an alert and the **Agent** fixes it. Nakara never reverts what is merged by itself.
9. **Layout and branches are copied when a Work Item starts; `verify` commands are read live**, as they are today.
10. **The Spec goes in the first Pull Request of the Merge Order**, so the **Meta Repository** needs no **Pull Request** when nothing changes there.
11. **Closing one Pull Request closes only that one.** The **Work Item** waits and the **Foreman** asks how to go on.
12. **Hooks are off by default, and the Operator can allow them per project.** Hooks run by themselves, are often written for developers' computers, and can be changed by anyone who can change the repository. An allowed hook runs only in a sandbox container, never on the host. When its content changes, it is off again until the **Operator** approves it.
13. **Rules guide the Foreman; they do not lock it.** Until a **Pull Request** is open, the **Foreman** may move a **Work Item** to another repository of its **Factory** or to another branch name, with a reason the **Operator** sees. It cannot use a branch that others merge into or that another **Work Item** works on. The base branch stays, because the **Handoff Gate** and branch protection rest on it. Four things stay locked: a merge needs the **Operator**'s click, new secrets and network reach need approval (ADR-0005), hooks need approval and a container, and the **Budget** holds.

## Considered options

- **Linked Work Items only.** No change to the model. Rejected: the parts are built, reviewed and tested apart, and each waits for a merge. They stay for work across **Factories**.
- **One Agent per repository, at the same time.** Faster. Rejected: two **Agents** can understand the contract between them differently.
- **One button that merges everything.** Rejected: a merge can start a deploy, and the **Operator** needs time to see it work before the next one.
- **Automatic revert after a part merge.** Rejected: a revert can do more damage, for example after a database migration.
- **Rules in a file in each repository.** Rejected: an **Agent** could change its own rules in a **Pull Request**, outside the approval of ADR-0005.
- **Project patterns in Nakara's code.** Free and fast. Rejected: every project writes its rules differently.

- **Hooks always off.** Simpler. Rejected: a project loses useful ones, such as formatting on save or a guard on secret files.

## Consequences

- `work_items.pr_url`, read in more than 20 files, moves behind one module that answers for all of a **Work Item**'s **Pull Requests**.
- Git submodules are not covered: the parent records each child's commit, so it needs a **Pull Request** of its own after the others merge.
- Best-of-N stays limited to a **Work Item** with one repository.
