import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ConversationDeltaDto } from "../../src/web/api.ts";
import { invalidateChange, revalidateLive } from "./events";
import { serverUrl } from "./runtime";

// The tab's one live stream (#167). Behind an HTTP/1.1 proxy (code-server's
// /proxy/<port>) a browser opens six connections per host, shared with every
// other tab of that host; a stream per panel used them up and requests hung.
// So one EventSource carries every change and every Conversation's delta.
// A stream that goes quiet is treated as dead: it reconnects with backoff
// and, meanwhile, live data is refetched by polling.

/** The server sends a heartbeat every 15 s; two missed mean the stream is dead. */
const STALL_MS = 35_000;
const WATCH_MS = 5_000;
/** While the stream is down, live data is refetched this often. */
const POLL_MS = 4_000;
const MAX_BACKOFF_MS = 30_000;

export type LiveState = "connecting" | "live" | "lost";

type DeltaListener = (delta: ConversationDeltaDto) => void;

class LiveStream {
  private source: EventSource | undefined;
  private users = 0;
  private lastEvent = 0;
  /** When the server last sent something; a reconnect attempt does not count. */
  lastHeard = 0;
  private attempts = 0;
  private watch: ReturnType<typeof setInterval> | undefined;
  private poll: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private client: QueryClient | undefined;
  private onOpen: (() => void) | undefined;
  private readonly deltas = new Set<DeltaListener>();
  private readonly watchers = new Set<() => void>();
  state: LiveState = "connecting";

  /** Start (or share) the stream; returns the function that releases it. */
  use(client: QueryClient, onOpen: () => void): () => void {
    this.client = client;
    this.onOpen = onOpen;
    if (this.users++ === 0) {
      this.connect();
      this.watch = setInterval(() => this.check(), WATCH_MS);
    }
    return () => {
      if (--this.users > 0) return;
      clearInterval(this.watch);
      clearTimeout(this.retry);
      this.stopPolling();
      this.source?.close();
      this.source = undefined;
    };
  }

  onDelta(listener: DeltaListener): () => void {
    this.deltas.add(listener);
    return () => this.deltas.delete(listener);
  }

  subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };

  private setState(state: LiveState) {
    if (this.state === state) return;
    this.state = state;
    for (const watcher of this.watchers) watcher();
  }

  private connect() {
    this.source?.close();
    const source = new EventSource(serverUrl("/api/events"));
    this.source = source;
    this.lastEvent = Date.now();
    const alive = () => {
      this.lastEvent = Date.now();
      this.lastHeard = this.lastEvent;
      if (this.state !== "live") {
        this.attempts = 0;
        this.stopPolling();
        this.setState("live");
      }
    };
    source.onopen = () => {
      alive();
      if (this.client) revalidateLive(this.client);
      this.onOpen?.();
    };
    source.onmessage = (event) => {
      alive();
      if (this.client) invalidateChange(this.client, event.data);
    };
    // The server's heartbeat, every 15 s.
    source.addEventListener("ping", alive);
    source.addEventListener("conversation_delta", (event) => {
      alive();
      let delta: ConversationDeltaDto;
      try {
        delta = JSON.parse((event as MessageEvent<string>).data);
      } catch {
        return;
      }
      for (const listener of this.deltas) listener(delta);
    });
    // EventSource retries on its own after an error, but not after a proxy
    // closed it for good (readyState CLOSED): the watchdog covers both.
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) this.lost();
    };
  }

  /** A heartbeat comes every 15 s: silence past STALL_MS is a dead stream. */
  private check() {
    if (this.retry) return;
    if (Date.now() - this.lastEvent > STALL_MS) this.lost();
  }

  private lost() {
    this.source?.close();
    this.source = undefined;
    this.setState("lost");
    this.startPolling();
    const backoff = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** this.attempts++);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (this.users > 0) this.connect();
    }, backoff);
  }

  private startPolling() {
    if (this.poll) return;
    this.poll = setInterval(() => {
      if (this.client) revalidateLive(this.client);
    }, POLL_MS);
  }

  private stopPolling() {
    clearInterval(this.poll);
    this.poll = undefined;
  }
}

const stream = new LiveStream();

/** Refetch live data as /api/events announces changes; the shell and the wizard subscribe. */
export function useChangeEvents() {
  const client = useQueryClient();
  const router = useRouter();
  useEffect(
    () =>
      stream.use(client, () => {
        // A page that failed while the server was away loads again. Only then:
        // a reload with nothing to load still renders, and the router then
        // puts the page at its top, away from what is being read (#251).
        const failed = (match: { status: string }) => match.status === "error";
        if (router.state.matches.some(failed))
          void router.invalidate({ filter: failed });
      }),
    [client, router],
  );
}

/** Whether live updates arrive now, for the status footer. */
export function useLiveState(): LiveState {
  return useSyncExternalStore(
    stream.subscribe,
    () => stream.state,
    () => "connecting" as const,
  );
}

/** When the tab last heard the server; 0 before its first event. */
export const lastEventAt = (): number => stream.lastHeard;

/** What a Conversation's Foreman is writing, from the tab's one stream. */
export function useConversationDeltas(
  conversationId: number,
  onDelta: DeltaListener,
) {
  const to = useRef(onDelta);
  to.current = onDelta;
  useEffect(
    () =>
      stream.onDelta((delta) => {
        if (delta.conversationId === conversationId) to.current(delta);
      }),
    [conversationId],
  );
}
