import { Icon } from "../../ui/icons";

/**
 * "New activity" above the composer (#230), while the Operator reads above a
 * chat-order feed and something new lands below. It takes the view down.
 */
export function NewBelow({
  shown,
  onJump,
}: {
  shown: boolean;
  onJump: () => void;
}) {
  if (!shown) return null;
  return (
    <button
      type="button"
      className="thread-new-below"
      aria-label="New activity below"
      onClick={onJump}
    >
      New activity
      <Icon name="arrow-down" className="size-icon-sm" />
    </button>
  );
}
