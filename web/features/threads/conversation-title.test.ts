import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { openRename, renameKey, renameTo } from "./conversation-title";
import { ConversationTitle } from "./conversation-title-view";

// The API module reads the page's runtime config; rendering never saves.
vi.mock("../../lib/api", () => ({ renameConversation: vi.fn() }));

describe("renaming a Conversation (#183)", () => {
  it("saves the trimmed new title", () => {
    expect(renameTo("  Release plan ", "halo")).toBe("Release plan");
    expect(renameTo("x".repeat(120), "halo")).toBe("x".repeat(120));
  });

  it("saves nothing for an empty, unchanged or too long value", () => {
    expect(renameTo("", "halo")).toBeNull();
    expect(renameTo("   ", "halo")).toBeNull();
    expect(renameTo(" halo ", "halo")).toBeNull();
    expect(renameTo("x".repeat(121), "halo")).toBeNull();
  });

  it("Enter saves, Escape cancels, other keys type", () => {
    const edit = { ...openRename("halo"), draft: "Release plan" };
    expect(renameKey("Enter", edit)).toEqual({
      action: "save",
      title: "Release plan",
    });
    expect(renameKey("Escape", edit)).toEqual({ action: "cancel" });
    expect(renameKey("a", edit)).toEqual({ action: "type" });
  });

  it("Enter on an empty or untouched field closes it and saves nothing", () => {
    expect(renameKey("Enter", { ...openRename("halo"), draft: "" })).toEqual({
      action: "cancel",
    });
    expect(renameKey("Enter", openRename("halo"))).toEqual({
      action: "cancel",
    });
  });

  it("an auto-title that lands while the field is open is not overwritten by Enter on the untouched field", () => {
    // The field opens on the first-line title.
    const edit = openRename("halo");
    // The title prop then changes to the auto-title; the field keeps what it
    // opened with, and Enter compares the draft with that, not the live title.
    const header = (title: string) =>
      renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(ConversationTitle, { id: 1, title }),
        ),
      );
    expect(header("Ringkasan PR minggu ini")).toContain(
      "Ringkasan PR minggu ini",
    );
    expect(renameKey("Enter", edit)).toEqual({ action: "cancel" });
    // A draft the Operator did type still saves.
    expect(renameKey("Enter", { ...edit, draft: "Mine" })).toEqual({
      action: "save",
      title: "Mine",
    });
  });

  it("the header shows the title with a Rename button", () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(ConversationTitle, { id: 1, title: "halo" }),
      ),
    );
    expect(html).toContain('<h1 class="conversation-title">halo</h1>');
    expect(html).toContain('aria-label="Rename"');
    expect(html).not.toContain("<input");
  });
});
