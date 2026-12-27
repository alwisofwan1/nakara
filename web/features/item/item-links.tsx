import { Link } from "@tanstack/react-router";
import { goOnWithout } from "../../lib/api";
import { Icon } from "../../ui/icons";
import { FormError, type Item, useItemMutation } from "./item-cards";
import {
  canGoOnWithout,
  hasPage,
  linkFactState,
  linkName,
  linkState,
  waitingText,
} from "./links";

type LinkedItem = Item["links"]["waitsFor"][number];

/** A Linked Work Item, named as the Foreman names it: "ledger #7" (#148). */
export function LinkedItemLink({ link }: { link: LinkedItem }) {
  if (!hasPage(link)) return <span>{linkName(link)}</span>;
  return (
    <Link
      to="/items/$itemId"
      params={{ itemId: String(link.id) }}
      title={link.title}
    >
      {linkName(link)}
    </Link>
  );
}

/** What a Work Item waits for, one row each, with how it stands (#46). */
export function WaitsForList({ links }: { links: LinkedItem[] }) {
  return (
    <ul className="link-list">
      {links.map((link) => (
        <li key={link.id}>
          <LinkedItemLink link={link} /> ({linkState(link)})
        </li>
      ))}
    </ul>
  );
}

/**
 * What a Linked Work Item waits for, in its thread (#148, #46): it starts
 * when the PR of each has merged. For one that closed without, the Operator
 * decides.
 */
export function WaitingNote({ item }: { item: Item }) {
  const { waitsFor } = item.links;
  const mutation = useItemMutation((other: number) =>
    goOnWithout(item.id, other),
  );
  const text = waitingText(item, waitsFor);
  if (text === null) return null;
  return (
    <div className="waiting-note" role="note">
      <Icon name="git-merge" className="size-icon shrink-0" />
      <div className="waiting-note-body">
        <p>{text}</p>
        <ul className="waiting-note-links" aria-label="Waits for">
          {waitsFor.map((link) => (
            <li key={link.id}>
              <div className="min-w-0">
                <p>
                  <LinkedItemLink link={link} /> · {linkState(link)}
                </p>
                {link.title && (
                  <p className="waiting-note-title">{link.title}</p>
                )}
              </div>
              {canGoOnWithout(link) && (
                <button
                  type="button"
                  className="ghost"
                  aria-label={`Go on without it: ${linkName(link)}`}
                  disabled={mutation.isPending}
                  onClick={() => mutation.mutate(link.id)}
                >
                  Go on without it
                </button>
              )}
            </li>
          ))}
        </ul>
        <FormError error={mutation.error} />
      </div>
    </div>
  );
}

/** A Work Item's links as facts under its title: what it waits for, and what waits for it. */
export function LinkFacts({ item }: { item: Item }) {
  const { waitsFor, waitedBy } = item.links;
  return (
    <>
      {waitsFor.map((link) => (
        <li key={link.id} className="thread-fact">
          <Icon name="link" className="size-icon" />
          <span>
            Waits for <LinkedItemLink link={link} />
            {linkFactState(link) && ` (${linkFactState(link)})`}
          </span>
        </li>
      ))}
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
