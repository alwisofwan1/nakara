import { describe, expect, it } from "vitest";
import {
  automationFacts,
  automationsHead,
  automationsView,
  closeBy,
  paneStep,
  showDisabledHint,
  showList,
  triggerIcon,
  triggerText,
} from "./phone-automations";

it("automationsHead counts those that are on", () => {
  const of = (...on: boolean[]) =>
    automationsHead(on.map((enabled) => ({ enabled })));
  expect(of()).toBeUndefined();
  expect(of(false)).toBe("0 of 1 on");
  expect(of(true)).toBe("1 of 1 on");
  expect(of(true, false, true)).toBe("2 of 3 on");
});

it("automationsView: the list stays when a refresh fails", () => {
  const at = { loaded: true, failed: false, count: 2 };
  expect(automationsView(at)).toBe("list");
  expect(automationsView({ ...at, failed: true })).toBe("stale");
  expect(automationsView({ ...at, count: 0 })).toBe("empty");
  const none = { ...at, loaded: false, count: 0 };
  expect(automationsView(none)).toBe("loading");
  expect(automationsView({ ...none, failed: true })).toBe("failed");
});

describe("automationFacts", () => {
  const cron = (nextFire: string | null) => ({ cron: "0 6 * * *", nextFire });
  const event = { cron: null, nextFire: null };
  const last = { id: 352, createdAt: "2026-12-27T03:44:10.000Z" };
  const line = (over: Partial<Parameters<typeof automationFacts>[0]>) =>
    automationFacts({
      enabled: true,
      itemCount: 12,
      triggers: [event],
      recentItems: [],
      ...over,
    })
      .map(({ text }) => text)
      .join("");
  it("gives a schedule's next run, the soonest of several", () => {
    const triggers = [
      cron("2026-12-29T06:00:00.000Z"),
      cron(null),
      cron("2026-12-28T06:00:00.000Z"),
    ];
    expect(line({ triggers })).toBe("Next 2026-12-28 06:00 UTC, 12 items");
    expect(line({ triggers, enabled: false, itemCount: 1 })).toBe(
      "Disabled, schedule next 2026-12-28 06:00 UTC, 1 item",
    );
  });
  it("says when a schedule never fires", () => {
    expect(line({ triggers: [cron(null)], itemCount: 0 })).toBe(
      "No match within 5 years, 0 items",
    );
  });
  it("else gives the last item, its id to copy", () => {
    expect(line({ recentItems: [last], itemCount: 31 })).toBe(
      "Last #352, 2026-12-27 03:44 UTC, 31 items",
    );
    expect(
      automationFacts({
        enabled: true,
        itemCount: 1,
        triggers: [event],
        recentItems: [last],
      }).map(({ kind }) => kind),
    ).toEqual(["text", "id", "text", "count"]);
  });
  it("else says that there is none", () => {
    expect(line({ itemCount: 0 })).toBe("No items yet");
  });
});

it("triggerText is the table's", () => {
  const event = { provider: "github", event: "issue_labeled", cron: null };
  expect(triggerText(event)).toBe("github · issue labeled");
  expect(triggerText({ ...event, cron: "0 2 * * 1" })).toBe("cron · 0 2 * * 1");
});

it("triggerIcon: one for each provider, else a bolt", () => {
  expect(
    ["github", "schedule", "slack", "telegram"].map((p) => triggerIcon(p)),
  ).toEqual(["git-pull-request", "clock", "hash", "message-circle"]);
  for (const other of ["nakara", "constructor", "", undefined])
    expect(triggerIcon(other)).toBe("zap");
});

it("showList: only a phone's pane replaces the list", () => {
  expect(showList({ phone: true, paneOpen: false })).toBe(true);
  expect(showList({ phone: true, paneOpen: true })).toBe(false);
  expect(showList({ phone: false, paneOpen: true })).toBe(true);
  expect(showList({ phone: false, paneOpen: false })).toBe(true);
});

it("showDisabledHint: only while it is off", () => {
  expect(showDisabledHint({ enabled: false })).toBe(true);
  expect(showDisabledHint({ enabled: true })).toBe(false);
});

it("closeBy steps back only from the entry that opening pushed", () => {
  expect(closeBy({ openedAt: 3, now: 3 })).toBe("back");
  expect(closeBy({ openedAt: 3, now: 5 })).toBe("replace");
  expect(closeBy({ openedAt: undefined, now: undefined })).toBe("replace");
});

describe("paneStep", () => {
  const at = { phone: true, paneOpen: true, entry: true, pushed: true };
  it("opening on a phone pushes one entry", () => {
    const opening = { ...at, entry: false, pushed: false };
    expect(paneStep(opening)).toBe("push");
    expect(paneStep({ ...opening, phone: false })).toBeNull();
    expect(paneStep({ ...at, pushed: false })).toBe("opened");
    expect(paneStep(at)).toBeNull();
  });
  it("an entry without the pane closes it, on a wide screen too", () => {
    expect(paneStep({ ...at, entry: false })).toBe("close");
    expect(paneStep({ ...at, entry: false, phone: false })).toBe("close");
  });
  it("an entry left over with nothing open is cleared", () => {
    expect(paneStep({ ...at, paneOpen: false })).toBe("clear");
    expect(paneStep({ ...at, paneOpen: false, entry: false })).toBeNull();
  });
});
