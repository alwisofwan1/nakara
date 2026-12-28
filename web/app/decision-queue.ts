// Decisions that can be undone (docs/specs/phone-redesign-3.md, 29 to 31): one
// is held for a moment before it is sent. No React here, so it can be tested.

export interface Decision {
  /** What it decides (`entryKey`): the same thing is never decided twice. */
  key: string;
  /** "Approving the Spec", while it can still be undone. */
  doing: string;
  /** "Spec approved", once the server confirmed it. */
  done: string;
  /** The Work Item, for the notice. */
  about: string;
  send: (options: { keepalive: boolean }) => Promise<unknown>;
  onUndo?: (() => void) | undefined;
  onRefused?: (() => void) | undefined;
}

export interface DecisionEvents {
  held: (decision: Decision) => void;
  /** It can no longer be undone: it was sent, or it was undone. */
  released: () => void;
  /** Confirmed; what it returns is awaited before the item may show again. */
  confirmed: (decision: Decision) => Promise<unknown>;
  refused: (decision: Decision, error: unknown) => Promise<unknown>;
}

export const UNDO_MS = 5000;

export class DecisionQueue {
  private held:
    | { decision: Decision; timer: ReturnType<typeof setTimeout> }
    | undefined;
  private readonly watchers = new Set<() => void>();
  /** What was decided and is not settled yet; a new set at each change. */
  pending: ReadonlySet<string> = new Set();
  private readonly events: DecisionEvents;

  constructor(events: DecisionEvents) {
    this.events = events;
  }

  subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  };

  private mark(key: string, on: boolean) {
    const next = new Set(this.pending);
    if (on) next.add(key);
    else next.delete(key);
    this.pending = next;
    for (const watcher of this.watchers) watcher();
  }

  /** Hold it; the decision before it is sent now. False: already decided. */
  decide = (decision: Decision): boolean => {
    if (this.pending.has(decision.key)) return false;
    this.flush();
    this.held = { decision, timer: setTimeout(() => this.flush(), UNDO_MS) };
    this.mark(decision.key, true);
    this.events.held(decision);
    return true;
  };

  undo = (key: string): void => {
    const decision = this.release(key);
    if (!decision) return;
    this.mark(key, false);
    decision.onUndo?.();
  };

  /** Send what is held now: `keepalive` where the page may be going away. */
  flush = (keepalive = false): void => {
    const decision = this.release();
    if (decision) void this.send(decision, keepalive);
  };

  private release(key?: string): Decision | undefined {
    const held = this.held;
    if (!held || (key !== undefined && held.decision.key !== key)) return;
    clearTimeout(held.timer);
    this.held = undefined;
    this.events.released();
    return held.decision;
  }

  private async send(decision: Decision, keepalive: boolean) {
    try {
      await decision.send({ keepalive });
    } catch (error) {
      decision.onRefused?.();
      await this.events.refused(decision, error).catch(() => {});
      this.mark(decision.key, false);
      return;
    }
    await this.events.confirmed(decision).catch(() => {});
    this.mark(decision.key, false);
  }
}
