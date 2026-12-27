import { Fragment, type ReactNode } from "react";
import { timeOfDay } from "../../lib/format";
import { Icon, type IconName } from "../../ui/icons";

/**
 * A thread in a phone's list (#43): a disc, the title, one line of facts and
 * its tags. The disc holds the number of new messages, or an icon; a ring in
 * the stage's colour means an agent works on it now.
 */
export function PhoneRow({
  id,
  className = "",
  selected,
  attention = false,
  icon,
  unread = 0,
  running = false,
  title,
  facts,
  at,
  tags,
  children,
}: {
  id: string;
  className?: string;
  selected: boolean;
  attention?: boolean;
  icon: IconName;
  unread?: number;
  running?: boolean;
  /** The title's link, which covers the row. */
  title: ReactNode;
  /** Said before the time, with commas between; empty ones are left out. */
  facts: readonly ReactNode[];
  at: string;
  tags: readonly ReactNode[];
  children?: ReactNode;
}) {
  const said = facts.filter(Boolean);
  const shown = tags.filter(Boolean);
  return (
    <article
      id={id}
      className={`thread-post phone-row ${className}`}
      data-selected={selected || undefined}
      data-unread={unread > 0 || undefined}
      data-attention={attention || undefined}
    >
      <span
        className="phone-disc"
        data-new={unread > 0 || undefined}
        data-running={running || undefined}
        aria-hidden="true"
      >
        {unread > 0 ? unread : <Icon name={icon} className="size-icon-rail" />}
      </span>
      <div className="phone-row-body">
        <h3 className="thread-title">{title}</h3>
        <p className="phone-row-facts">
          {said.map((fact, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: The facts keep their order.
            <Fragment key={index}>{fact}, </Fragment>
          ))}
          <time dateTime={at} title={at}>
            {timeOfDay(at)}
          </time>
        </p>
        {shown.length > 0 && (
          <ul className="thread-tags" aria-label="Status">
            {shown}
          </ul>
        )}
        {children}
      </div>
    </article>
  );
}
