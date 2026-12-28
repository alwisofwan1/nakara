import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useWaiting, useFactoryState, useWorking } from "../../app/waiting";
import { useFactories } from "../../app/factory";
import { failingChecks, HealthLines, useHealth } from "../../app/health";
import { useOpenNewWork } from "../../app/phone-bar";
import { RunRows } from "../../app/run-rows";
import { useTheme } from "../../app/theme";
import { unreadQuery } from "../../lib/api";
import { plural, relativeTime } from "../../lib/format";
import { Icon } from "../../ui/icons";
import { Sheet, SheetRow } from "../../ui/sheet";
import { useNow } from "../item/item-cards";

/**
 * A phone's Home (docs/specs/phone-redesign-3.md, 6 and 7): what waits, the
 * channels, and the agents at work.
 */
export function PhoneHome() {
  const factories = useFactories();
  const { byFactory } = useWaiting();
  const state = useFactoryState();
  const unread = useQuery(unreadQuery).data;
  const working = useWorking();
  const now = useNow(working.length ? 1000 : 30_000);
  const newWork = useOpenNewWork();
  return (
    <section className="phone-tab-page">
      <header className="phone-large">
        <h1 className="phone-large-title">Nakara</h1>
        <button
          type="button"
          className="phone-button"
          aria-label="New work"
          onClick={newWork}
        >
          <Icon name="plus" className="size-avatar" />
        </button>
        <Me />
      </header>
      <Waiting now={now} />
      <h2 className="phone-list-heading">Factories</h2>
      <nav aria-label="Factories">
        <ul>
          <li>
            <Link
              to="/all"
              className="phone-list-row"
              data-strong={Boolean(unread?.home) || undefined}
            >
              <Icon name="hash" className="phone-hash" />
              <span className="phone-list-text">
                <span className="phone-list-title">all</span>
                <span className="phone-list-note">
                  Every factory, and the daily digest
                </span>
              </span>
              <Unread count={unread?.home ?? 0} />
            </Link>
          </li>
          {factories.map(({ slug, name }) => {
            const { text, tone } = state(slug);
            const waits = byFactory.get(slug) ?? 0;
            const news = unread?.factories[slug] ?? 0;
            return (
              <li key={slug}>
                <Link
                  to="/f/$slug/threads"
                  params={{ slug }}
                  className="phone-list-row"
                  title={name}
                  data-strong={waits > 0 || news > 0 || undefined}
                >
                  <Icon name="hash" className="phone-hash" />
                  <span className="phone-list-text">
                    <span className="phone-list-title">{slug}</span>
                    <span className="phone-list-note" data-tone={tone}>
                      {text}
                    </span>
                  </span>
                  <Unread count={news} />
                  {waits > 0 && (
                    <span className="phone-count">
                      {waits}
                      <span className="sr-only"> waiting</span>
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
          <li>
            <Link to="/factories/new" className="phone-list-row">
              <Icon name="plus" className="phone-hash" />
              <span className="phone-list-text text-muted">Add a factory</span>
            </Link>
          </li>
        </ul>
      </nav>
      {working.length > 0 && (
        <>
          <h2 className="phone-list-heading">Working now</h2>
          <RunRows label="Working now" runs={working} now={now} />
        </>
      )}
    </section>
  );
}

/** Unread Conversations of a channel, in words: amber counts only what waits. */
function Unread({ count }: { count: number }) {
  return count > 0 && <span className="phone-list-value">{count} new</span>;
}

/** One line for what waits on the Operator. */
function Waiting({ now }: { now: number }) {
  const { loaded, count, decisions, byFactory, oldest } = useWaiting();
  if (!loaded) return null;
  const places = [...byFactory.keys()];
  if (count === 0)
    return (
      <Link to="/inbox" className="phone-wait">
        <Icon name="check" className="size-avatar shrink-0 text-ok" />
        <span className="phone-list-text">
          <span className="phone-wait-title">Nothing waits for you</span>
        </span>
      </Link>
    );
  const n = decisions.length;
  return (
    <Link
      to={n > 0 ? "/catch-up" : "/inbox"}
      className="phone-wait"
      data-waiting=""
    >
      <span className="phone-list-text">
        <span className="phone-wait-title">
          {n > 0
            ? `${plural(n, "decision")} ${n === 1 ? "waits" : "wait"}`
            : `${plural(count, "thing")} ${count === 1 ? "waits" : "wait"}`}{" "}
          for you
        </span>
        <span className="phone-list-note">
          {places.length === 1
            ? `In #${places[0]}`
            : `In ${places.length} factories`}
          {oldest && `, oldest from ${relativeTime(oldest, now)}`}
        </span>
      </span>
      <span className="phone-wait-action">{n > 0 ? "Catch up" : "Open"}</span>
    </Link>
  );
}

const PLACES = [
  { to: "/runs", icon: "play", label: "Runs" },
  { to: "/home/connectors", icon: "plug", label: "Connectors" },
  { to: "/settings", icon: "sliders", label: "Settings" },
] as const;

/** The Operator: the instance's health, its own pages and the theme. */
function Me() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const [theme, setTheme] = useTheme();
  const health = useHealth();
  const { summary, failing } = health;
  const bad = summary.tone === "bad";
  const other = theme === "dark" ? "light" : "dark";
  return (
    <>
      <button
        type="button"
        className="phone-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          bad ? `You and settings: ${summary.label}` : "You and settings"
        }
        onClick={() => setOpen(true)}
      >
        <span className="phone-me" aria-hidden="true">
          OP
          {bad && (
            <span className="phone-me-alert">
              <Icon name="circle-alert" className="size-icon" />
            </span>
          )}
        </span>
      </button>
      <Sheet
        title="Operator"
        description={summary.label}
        open={open}
        onOpenChange={setOpen}
      >
        <nav className="sheet-group" aria-label="Workspace">
          {PLACES.map(({ to, icon, label }) => (
            <Link key={to} to={to} className="sheet-row" onClick={close}>
              <SheetRow icon={icon} label={label} />
            </Link>
          ))}
          <Link to="/setup" className="sheet-row" onClick={close}>
            <SheetRow
              icon="wrench"
              label="Setup"
              value={failing > 0 ? failingChecks(failing) : undefined}
              bad
            />
          </Link>
          <button
            type="button"
            className="sheet-row"
            onClick={() => setTheme(other)}
          >
            <SheetRow
              icon={theme === "dark" ? "sun" : "moon"}
              label={`Switch to ${other} theme`}
            />
          </button>
        </nav>
        <section className="sheet-health" aria-label="System status">
          <HealthLines health={health} onOpen={close} />
        </section>
      </Sheet>
    </>
  );
}
