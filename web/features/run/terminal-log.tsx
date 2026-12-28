import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useId, useRef, useState } from "react";
import { usePhone } from "../../app/phone";
import { Icon } from "../../ui/icons";
import type { LogEntry, LogState } from "./log";

// A run's transcript as a read-only terminal (#169): ANSI colours by entry
// kind, the live tail followed while the reader is at the bottom, search,
// links, and smooth scrolling on long logs. Nothing typed reaches a process.

const SCROLLBACK = 50_000;

/** A theme colour as `r;g;b`, resolved through the page's CSS (light-dark included). */
function rgb(variable: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${variable})`;
  probe.style.display = "none";
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  const [r = 220, g = 217, b = 229] = (color.match(/\d+(\.\d+)?/g) ?? []).map(
    Number,
  );
  return `${Math.round(r)};${Math.round(g)};${Math.round(b)}`;
}

const hex = (triple: string) =>
  `#${triple
    .split(";")
    .map((n) => Number(n).toString(16).padStart(2, "0"))
    .join("")}`;

interface Palette {
  text: string;
  faint: string;
  hunk: string;
  bad: string;
  bg: string;
  line: string;
  add: string;
}

function palette(): Palette {
  return {
    text: rgb("--color-log-text"),
    faint: rgb("--color-log-faint"),
    hunk: rgb("--color-log-hunk"),
    bad: rgb("--color-log-bad"),
    bg: rgb("--color-log-bg"),
    line: rgb("--color-log-control"),
    add: rgb("--color-log-add"),
  };
}

const RESET = "\x1b[0m";
const fg = (triple: string) => `\x1b[38;2;${triple}m`;
const crlf = (text: string) => text.replace(/\r?\n/g, "\r\n");

/** One entry as terminal lines: its tone, and its detail indented under it. */
export function entryLines(entry: LogEntry, colors: Palette): string {
  const tone =
    entry.kind === "tool"
      ? `\x1b[1m${fg(colors.hunk)}`
      : entry.kind === "error"
        ? fg(colors.bad)
        : entry.kind === "text"
          ? fg(colors.text)
          : fg(colors.faint);
  let out = `${tone}${crlf(entry.text)}${RESET}\r\n`;
  if (entry.detail)
    out += `${fg(colors.faint)}${entry.detail
      .split("\n")
      .map((l) => `  │ ${l}`)
      .join("\r\n")}${RESET}\r\n`;
  return out;
}

export function TerminalLog({
  entries,
  ended,
  queued,
}: {
  entries: LogState["entries"];
  ended: boolean;
  queued: boolean;
}) {
  const phone = usePhone();
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const colors = useRef<Palette | null>(null);
  // How many entries are on screen, and the first one's id, to append or redraw.
  const shown = useRef<{ count: number; first: number | undefined }>({
    count: 0,
    first: undefined,
  });
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const searchId = useId();

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const c = palette();
    colors.current = c;
    const mono = getComputedStyle(el).fontFamily;
    const terminal = new Terminal({
      disableStdin: true,
      convertEol: false,
      cursorBlink: false,
      cursorStyle: "bar",
      cursorInactiveStyle: "none",
      scrollback: SCROLLBACK,
      fontFamily: mono,
      fontSize: 13,
      lineHeight: 1.35,
      allowProposedApi: true,
      theme: {
        background: hex(c.bg),
        foreground: hex(c.text),
        cursor: hex(c.faint),
        selectionBackground: `${hex(c.hunk)}55`,
        scrollbarSliderBackground: `${hex(c.line)}aa`,
        scrollbarSliderHoverBackground: hex(c.line),
      },
    });
    const fit = new FitAddon();
    const finder = new SearchAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(finder);
    terminal.loadAddon(
      new WebLinksAddon((_event, uri) => {
        window.open(uri, "_blank", "noopener,noreferrer");
      }),
    );
    terminal.open(el);
    // ⌘F / Ctrl+F in the terminal searches it.
    terminal.attachCustomKeyEventHandler((event) => {
      if (
        event.type === "keydown" &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        searchBox.current?.focus();
        return false;
      }
      return true;
    });
    term.current = terminal;
    search.current = finder;
    shown.current = { count: 0, first: undefined };
    const refit = () => {
      try {
        fit.fit();
      } catch {
        // Hidden (a closed tab): fit again once it shows.
      }
    };
    refit();
    // Fit on the next frame: fitting inside the observer's callback resizes
    // what it observes, which the browser reports as a loop.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(refit);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      // Two frames later: xterm 6.0.0's viewport sync, already queued for the
      // next frame, reads the renderer's dimensions, which dispose() removes,
      // and throws "reading 'dimensions'".
      requestAnimationFrame(() =>
        requestAnimationFrame(() => terminal.dispose()),
      );
      term.current = null;
      search.current = null;
    };
  }, []);

  // Append new entries; redraw when the log was replaced.
  useEffect(() => {
    const terminal = term.current;
    const c = colors.current;
    if (!terminal || !c) return;
    const state = shown.current;
    const replaced =
      entries.length < state.count || entries[0]?.id !== state.first;
    if (replaced || (state.count === 0 && entries.length === 0)) {
      terminal.reset();
      state.count = 0;
      state.first = entries[0]?.id;
      if (entries.length === 0)
        terminal.write(
          `${fg(c.faint)}${
            ended
              ? "No log was recorded."
              : queued
                ? "Waiting for the run to start…"
                : "Waiting for output…"
          }${RESET}\r\n`,
        );
    }
    if (entries.length > state.count) {
      // Follow the end only while the reader is already there.
      const buffer = terminal.buffer.active;
      const atEnd = buffer.viewportY >= buffer.baseY;
      terminal.write(
        entries
          .slice(state.count)
          .map((e) => entryLines(e, c))
          .join(""),
        () => {
          if (atEnd) terminal.scrollToBottom();
        },
      );
      state.count = entries.length;
      state.first = entries[0]?.id;
    }
    terminal.options.cursorStyle = ended ? "underline" : "bar";
    terminal.options.cursorInactiveStyle = ended ? "none" : "bar";
  }, [entries, ended, queued]);

  const find = (backwards: boolean) => {
    if (!query) return;
    const c = colors.current;
    if (!c) return;
    // Matches in the log's blue, the current one in its green.
    const options = {
      decorations: {
        matchOverviewRuler: hex(c.hunk),
        activeMatchColorOverviewRuler: hex(c.add),
        matchBackground: `${hex(c.hunk)}55`,
        activeMatchBackground: `${hex(c.add)}99`,
      },
    };
    if (backwards) search.current?.findPrevious(query, options);
    else search.current?.findNext(query, options);
  };

  const copy = async () => {
    const text = entries
      .map((e) => (e.detail ? `${e.text}\n${e.detail}` : e.text))
      .join("\n");
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="terminal-log">
      <div className="terminal-log-bar">
        <label htmlFor={searchId} className="sr-only">
          Search log
        </label>
        <Icon name="search" className="size-icon-sm text-log-faint" />
        <input
          id={searchId}
          ref={searchBox}
          type="search"
          value={query}
          placeholder={phone ? "Search log" : "Search log (⌘F)"}
          className="terminal-log-search"
          onChange={(event) => {
            setQuery(event.target.value);
            if (!event.target.value) search.current?.clearDecorations();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              find(event.shiftKey);
            } else if (event.key === "Escape") {
              setQuery("");
              search.current?.clearDecorations();
              term.current?.focus();
            }
          }}
        />
        <button
          type="button"
          className="terminal-log-button"
          aria-label="Previous match"
          onClick={() => find(true)}
        >
          ↑
        </button>
        <button
          type="button"
          className="terminal-log-button"
          aria-label="Next match"
          onClick={() => find(false)}
        >
          ↓
        </button>
        <button
          type="button"
          className="terminal-log-button"
          onClick={() => void copy()}
        >
          {copied ? "Copied" : "Copy log"}
        </button>
      </div>
      <div
        ref={host}
        role="log"
        aria-label="Run log"
        className="terminal-log-screen font-mono"
      />
    </div>
  );
}
