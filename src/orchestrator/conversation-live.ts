// What a Conversation Turn is writing right now (#144): its text so far and
// the tools it has started, published as it streams. Nothing here is stored;
// the answer is, once the turn ends.
import { EventEmitter } from "node:events";

import { Throttle } from "./throttle.ts";

/** About 20 events a second at most, per turn. */
export const DELTA_INTERVAL_MS = 50;

export interface Streaming {
  conversationId: number;
  turnId: number;
  /** The answer's text so far. */
  text: string;
  /** The tools started so far, in order, each once. */
  tools: string[];
}

interface Events {
  delta: [Streaming];
  end: [{ conversationId: number; turnId: number }];
}

interface Live extends Streaming {
  throttle: Throttle;
}

export class ConversationLive extends EventEmitter<Events> {
  private readonly turns = new Map<number, Live>(); // turn id → state

  /** A turn starts writing. */
  begin(conversationId: number, turnId: number): void {
    const live: Live = {
      conversationId,
      turnId,
      text: "",
      tools: [],
      throttle: new Throttle(
        () => this.emit("delta", snapshot(live)),
        DELTA_INTERVAL_MS,
      ),
    };
    this.turns.set(turnId, live);
  }

  text(turnId: number, delta: string): void {
    const live = this.turns.get(turnId);
    if (!live || !delta) return;
    live.text += delta;
    live.throttle.call();
  }

  tool(turnId: number, name: string): void {
    const live = this.turns.get(turnId);
    if (!live || live.tools.includes(name)) return;
    live.tools.push(name);
    live.throttle.call();
  }

  /** The text written so far, for a Stop that keeps it. */
  written(turnId: number): string {
    return this.turns.get(turnId)?.text ?? "";
  }

  /** The turn has ended: what is pending goes out, then its end. */
  end(turnId: number): void {
    const live = this.turns.get(turnId);
    if (!live) return;
    live.throttle.flush();
    this.turns.delete(turnId);
    this.emit("end", { conversationId: live.conversationId, turnId });
  }

  /**
   * What a Conversation's turn has written so far, for a stream that opens
   * mid-answer; undefined until it has written or started anything.
   */
  streaming(conversationId: number): Streaming | undefined {
    for (const live of this.turns.values())
      if (
        live.conversationId === conversationId &&
        (live.text || live.tools.length)
      )
        return snapshot(live);
    return undefined;
  }
}

const snapshot = ({
  conversationId,
  turnId,
  text,
  tools,
}: Streaming): Streaming => ({
  conversationId,
  turnId,
  text,
  tools: [...tools],
});
