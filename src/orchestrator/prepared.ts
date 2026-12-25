// What a run leaves on its Work Item once its clones are made: the plan they
// follow, and the setup commands that failed.
//
// A clone whose setup failed still gets its run: the agent may not need what
// failed. The Operator sees it on the Work Item, once per repository.
import type { Store } from "../db.ts";
import type { Definition } from "../definition/load.ts";
import { currentPlan } from "../domain/repository-plan.ts";
import type { Workspace } from "../runner/workspace.ts";

/**
 * Keep the plan the clones were made by. Not earlier: until then a wrong rule
 * can still be fixed. Read again, since a Foreman Turn may have settled the
 * branch meanwhile.
 */
export function keepPlan(
  store: Pick<Store, "item" | "updateItem">,
  itemId: number,
  def: Definition,
): string | null {
  const item = store.item(itemId);
  if (!item) return null;
  const plan = currentPlan(item, def);
  const next = plan && JSON.stringify(plan);
  if (next !== item.repository_plan)
    store.updateItem(itemId, { repository_plan: next });
  return next;
}

export function reportSetup(
  store: Pick<Store, "messages" | "addMessage">,
  itemId: number,
  ws: Pick<Workspace, "setupFailures">,
): void {
  const failures = ws.setupFailures ?? [];
  for (const slug of new Set(failures.map((f) => f.slug))) {
    const start = `Setup of ${slug} failed.`;
    if (
      store
        .messages(itemId)
        .some((m) => m.author === "factory" && m.body.startsWith(start))
    )
      continue;
    const lines = failures
      .filter((f) => f.slug === slug)
      .map((f) => `- \`${f.command}\`: ${f.error}`);
    store.addMessage(
      itemId,
      "factory",
      `${start} The agents go on and are told about it.\n${lines.join("\n")}\nCheck that the runner's image has the tools and that its egress allows the sites they download from. A new work item runs setup again.`,
    );
  }
}
