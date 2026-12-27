# A Conversation is read-only and is not a Work Item

The Operator wants to talk to a **Foreman** the way they would talk to a chat bot: ask, brainstorm and ask for a **Report** without starting work (epic #140). Until now every Message belonged to a **Work Item**, so every question cost a **Work Item** with a **Budget**, a **Stage** and **Events**.

A **Conversation** is a new thing beside the **Work Item**, not a kind of one. In a **Conversation**, the **Foreman** answers with read-only tools in a **Conversation Turn**. Work starts only when the Operator turns the **Conversation**, or a part of it, into a **Work Item**, which then follows **Policy** as any other does.

## Rules

1. **Read-only by reach, not by instruction (ADR 0003).**
   - **Where it runs.** A **Conversation Turn** runs in the **Factory**'s **Runner** like any **Foreman Turn**. It reads a read-only checkout of each repository's default branch.
   - **Its tools.** Its tool list is a separate constant in code. The `nakara` MCP server in conversation mode exposes only read tools and `offer_work_item`. That tool records an offer that the Operator must accept: it creates nothing.
   - **Host checks.** The host applies only offers. Any other action file entry from a **Conversation Turn** is refused and logged.
2. **Not a Work Item.**
   - A **Conversation** has no **Stage**, **Status**, **Budget**, **Events** or **Approvals**. Its Messages and turns live in their own tables.
   - A **Run** row belongs to exactly one **Work Item** or one **Conversation**. A database `CHECK` enforces this, so no read model can count one as the other.
   - Outcome metrics (merge rate, cost per merged PR) stay about **Work Items** only.
3. **Money.**
   - A **Conversation Turn** counts toward its **Foreman**'s **Factory**'s **Daily Budget**, stopped turns included, at what they used.
   - The scheduler holds it at the cap like any **Run**.
   - There is no cap per turn and no **Budget** per **Conversation**: the **Daily Budget** is the only limit, and the Operator can **Stop** an answer at any time (Operator, 2026-12-12).
4. **Interactive first.**
   - Concurrency: at most one turn per **Conversation** and **Factory** runs at a time. Messages that arrive meanwhile wait for the next turn, as **Events** do for a **Foreman Turn**.
   - Slots: a turn takes an instance slot like any **Run**, but the scheduler starts it ahead of queued **Agent Runs**, because a person is waiting. There is no limit on how many slots **Conversation Turns** take (Operator, 2026-12-12).
   - Sessions: the **Foreman** session is resumed per **Conversation** and **Factory**, so a reply needs no cold start. The checkout is refreshed when the default branch moves, not on every message.
5. **Ask first, work on purpose.**
   - The factory composer starts in Ask mode.
   - An **Agent** is never dispatched from a **Conversation**.
   - A **Work Item** made from a **Conversation** has the intake `conversation` and a link back. From then on it is an ordinary **Work Item**.
   - **From chat (#179).** In Telegram and Slack, a mention or a message to the bot starts a **Conversation**, not a **Work Item** (Operator, 2026-12-14). A reply to the **Foreman**'s answer (in Slack, any reply in its thread) goes on in that **Conversation**, which shows in the web feed too. The answer streams into one message, with Stop, and carries **Make it a Work Item** when the **Foreman** offers one.
   - **One meaning per word (Operator, 2026-12-15).** `/work` asks the **Foreman** for a draft, everywhere: it offers a **Work Item** from the whole thread, and the Operator makes it. `work: <request>` makes a **Work Item** at once, as a chat request did before #179.
6. **Mentions keep Policy in the loop.**
   - In a **Conversation**, a **Mention** names a **Factory**, and that **Factory**'s **Foreman** answers. Each **Foreman** is billed to its own **Factory**.
   - In a **Work Item**, a **Mention** names one of its own **Factory**'s **Agents** and becomes an Event. The **Foreman** turns it into a **Follow-up** or a dispatch, and **Policy** allows or refuses that like any action.
   - **Agents** never mention each other.
7. **Voices.**
   - Inside Nakara, an **Agent**'s report shows under that **Agent**'s name.
   - The Tracking Issue on GitHub keeps one voice, the factory's, as before.
8. **Reports are data.** A **Report**, including the daily digest posted to **Home**, is built from read models with no **Run** and no model call, so asking for numbers is free.
9. **Linked Work Items wait in Policy.**
   - A **Work Item** may wait for several others (#46). It starts no **Run** until the **Pull Request** of every one of them merges. The last merge wakes it with one Event; an earlier one wakes nobody.
   - If one of them closes unmerged, the waiting item's **Foreman** asks the Operator at once, once for that one. It starts no **Agent Run**. The Operator may go on without that one; the item still waits for the others.
   - A wait that would close a cycle is refused.

## Considered options

- **A Conversation as a Work Item with a "chat" Stage.** One table and one flow. Rejected for three reasons:
  - every question would carry a **Budget**, a **Stage** and a Tracking Issue path it never uses;
  - it would distort the outcome metrics;
  - the **Policy** state machine would grow a branch that takes no action.
- **Answer with a plain model API call instead of a harness in the Runner.** Faster and cheaper per message. Rejected for factory Conversations, because the **Foreman** could no longer read the repositories, and the call would sit outside the sandbox and egress rules of ADR 0003. A data-only path stays for **Home** questions that name no **Factory** (rule 8).
- **Free mentions between agents, as in Cookout** (`experiments/cookout`). The most fluid. Rejected because it starts **Runs** that no **Policy** check or **Budget** sees: Cookout itself has no budget and no stop.
- **A separate "Foreman" channel per Factory.** Rejected by the Operator (2026-12-12). **Conversations** sit in the Threads feed beside **Work Items**, with a filter.

## Consequences

- **`CONTEXT.md`** gains **Conversation**, **Conversation Turn**, **Home**, **Mention**, **Report** and **Linked Work Item**. **Run**, **Message** and **Intake** widen to include them.
- **`runs`:**
  - `item_id` becomes nullable, beside a new `conversation_id`, with a `CHECK` that exactly one is set. One table, so the Runs page, logs, Stop and the **Daily Budget** work unchanged (Operator, 2026-12-12);
  - each read model that counts **Runs** per **Work Item** keeps its inner join or filters on `item_id IS NOT NULL`, and the slice that adds the column lists and tests each of them;
  - the **Daily Budget** sum covers both.
- **`foreman-runner`** gains a conversation mode with its own prompt, tool list and session key. The work-item mode does not change.
- **The UI:**
  - a **Conversation**'s live line names what the **Foreman** is doing ("Reading run #212") and shows the tools it used, never a vague "AI is thinking" (`PRODUCT.md`, Exact);
  - answers stream and can be stopped.
- **`PRODUCT.md`** records the ask-first composer and the change from one voice to agents speaking as themselves inside Nakara.

## Amendment: Connectors are read through a gate (#188)

A **Conversation Turn** may read the systems a team works in through the factory's **Connectors**: factory MCP servers marked `conversation: true`, whose reach waits for the Operator's approval as any Definition change (ADR 0005). A Connector reaches the turn only through Nakara's read-only gate, inside the turn's sandbox (ADR 0003). The gate lists the server's tools, offers back only those the Operator listed **and** the server itself annotates `readOnlyHint: true`, and refuses any other name. A tool name that looks like a write is refused at load. A tool the server does not annotate is not offered, even when listed. The server's word decides, every turn, so an upgrade that turns a tool into a write loses it. Without the Foreman's sandbox, a turn gets no Connector. Rule 1 stands: what a Conversation can call is fixed by code (the constant tool list and the gate), never by the Foreman's instructions.

## Amendment: Offered actions

A **Foreman** that can only read answered "delete the ones I don't use" with steps for the Operator to click. It may now offer to act, as it offers a **Work Item**, with `offer_actions`: archive or delete **Conversations**, and message, retry, stop, cancel or raise the budget of a **Work Item**. Rule 1 stands: the turn still changes nothing.

- **The Operator decides.** The tool leaves a file; the answer carries a button for each action; only a press does it. Deleting and cancelling ask once more.
- **The card shows the truth.** When the turn ends, the host reads what each action names from the database and drops what is not the **Factory**'s own. Ids, titles and counts on the card come from there. The Foreman writes only the reason, and the text of a message, which is shown in full. Text it read somewhere can make it offer something wrong, not make a button do something other than it says.
- **The same path as the web UI.** Each goes through the checks its own button has, so **Policy** holds. A delete keeps a **Conversation** that changed after the offer. Each is done at most once, and Nakara says so in the **Conversation**, which the Foreman reads in its next turn.
- **Not offered.** Merging, approving a **Spec**, answering a question's **Approval** and changing the **Definition** stay with their own screens: there the Operator must read more than a card shows.
- **Chats.** Slack and Telegram link to the **Conversation** in Nakara, for they show no card.
