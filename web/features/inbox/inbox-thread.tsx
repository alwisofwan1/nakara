import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, type Ref, useEffect, useRef } from "react";
import { itemQuery } from "../../lib/api";
import { EmptyState } from "../../ui/empty-state";
import { Icon } from "../../ui/icons";
import { ItemView } from "../item/item-view";

/**
 * The Inbox's right side: the selected work item's thread, as the Threads
 * tab's panel shows it, with a way back to the list below the drawer width.
 */
export function InboxThread({ id }: { id: number }) {
  const { data, error, dataUpdatedAt } = useQuery(itemQuery(id));
  const navigate = useNavigate({ from: "/inbox" });
  // Acting in the thread refetches the item; the list follows at once
  // rather than waiting for the server's change event.
  const client = useQueryClient();
  const seen = useRef(dataUpdatedAt);
  useEffect(() => {
    if (seen.current && dataUpdatedAt !== seen.current)
      void client.invalidateQueries({ queryKey: ["inbox"] });
    seen.current = dataUpdatedAt;
  }, [dataUpdatedAt, client]);
  // Escape closes the thread, unless a field or an open menu wants it.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !target.closest("input, textarea, select, [role=menu], [role=dialog]")
    )
      void navigate({
        search: (prev) => ({ ...prev, item: undefined }),
        resetScroll: false,
      });
  };
  return (
    <aside
      className="thread-panel"
      aria-label={`Work item #${id}`}
      onKeyDown={onKeyDown}
    >
      <div className="thread-panel-bar">
        <Link
          className="thread-back"
          to="/inbox"
          search={(prev) => ({ ...prev, item: undefined })}
          resetScroll={false}
        >
          <Icon name="arrow-left" className="size-icon" />
          Inbox
        </Link>
        <span className="thread-panel-label">
          Thread <span className="text-muted">#{id}</span>
        </span>
        <Link
          className="channel-icon"
          to="/items/$itemId"
          params={{ itemId: String(id) }}
          aria-label="Open as a page"
          title="Open as a page"
        >
          <Icon name="square-arrow-out-up-right" className="size-icon" />
        </Link>
        <Link
          className="channel-icon thread-close"
          to="/inbox"
          search={(prev) => ({ ...prev, item: undefined })}
          resetScroll={false}
          aria-label="Close thread"
          title="Close thread"
        >
          <Icon name="x" className="size-icon-rail" />
        </Link>
      </div>
      <div className="thread-panel-body">
        {data ? (
          <ItemView key={data.id} item={data} />
        ) : (
          <p className="text-meta text-muted" role="status">
            {error ? error.message : "Loading…"}
          </p>
        )}
      </div>
    </aside>
  );
}

/** The right side while no row is selected. */
export function NoThread({ ref }: { ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="inbox-no-thread">
      <EmptyState icon="message-square" title="Pick a Work Item">
        Its whole story, from intake to Handoff, reads like a thread.
      </EmptyState>
    </div>
  );
}
