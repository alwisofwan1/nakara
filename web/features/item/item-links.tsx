import { Link } from "@tanstack/react-router";
import { goOnWithout } from "../../lib/api";
import { Icon } from "../../ui/icons";
import { FormError, type Item, useItemMutation } from "./item-cards";

type LinkedItem = NonNullable<Item["links"]["waitsFor"]>;

/** A Linked Work Item, named as the Foreman names it: "ledger #7" (#148). */
export function LinkedItemLink({ link }: { link: LinkedItem }) {
  return (
    <Link
      to="/items/$itemId"
      params={{ itemId: String(link.id) }}
      title={link.title}
    >
      {link.factory} #{link.id}
    </Link>
  );
}

const closed = (link: LinkedItem) =>
  link.stage === "complete" || link.stage === "cancelled";

/**
 * What a Linked Work Item waits for, in its thread (#148): it starts when
 * the other's PR merges; if that one closed without, the Operator decides.
 */
export function WaitingNote({ item }: { item: Item }) {
  const other = item.links.waitsFor;
  const mutation = useItemMutation(() => goOnWithout(item.id));
  if (
    !other ||
    other.merged ||
    item.stage === "complete" ||
    item.stage === "cancelled"
  )
    return null;
  return (
    <div className="waiting-note" role="note">
      <Icon name="git-merge" className="size-icon shrink-0" />
      {closed(other) ? (
        <div className="grid gap-2">
          <p>
            <LinkedItemLink link={other} /> closed without merging, so this Work
            Item can't start from it. Go on without it, or cancel this one.
          </p>
          <div>
            <button
              type="button"
              className="ghost"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(undefined)}
            >
              Go on without it
            </button>
          </div>
          <FormError error={mutation.error} />
        </div>
      ) : (
        <p>
          Waiting on <LinkedItemLink link={other} />. I start when its PR
          merges.
        </p>
      )}
    </div>
  );
}

/** The links as facts: what it waits for, and what waits for it. */
export function LinkFacts({ item }: { item: Item }) {
  const { waitsFor, waitedBy } = item.links;
  return (
    <>
      {waitsFor && (
        <li className="thread-fact">
          <Icon name="link" className="size-icon" />
          <span>
            Waits for <LinkedItemLink link={waitsFor} />
            {waitsFor.merged && " (merged)"}
          </span>
        </li>
      )}
      {waitedBy.length > 0 && (
        <li className="thread-fact">
          <Icon name="link" className="size-icon" />
          <span>
            {waitedBy.map((link, index) => (
              <span key={link.id}>
                {index > 0 && ", "}
                <LinkedItemLink link={link} />
              </span>
            ))}{" "}
            {waitedBy.length === 1 ? "waits" : "wait"} for this
          </span>
        </li>
      )}
    </>
  );
}
