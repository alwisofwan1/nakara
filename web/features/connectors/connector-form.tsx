// Shared by a factory's Connectors tab and Home's (#188).
import * as Dialog from "@radix-ui/react-dialog";

import type { connectorsQuery } from "../../lib/api";

export type Data = Awaited<
  ReturnType<NonNullable<ReturnType<typeof connectorsQuery>["queryFn"]>>
>;
export type Server = Data["servers"][number];
export type Entry = Data["catalog"][number];

/** Who gets a server: the Conversation, Work Item agents, or both (#188, Q1). */
export type Scope = "conversation" | "both" | "agents";
export const scopeOf = (s: {
  conversation: boolean;
  agents: boolean;
}): Scope => (s.conversation ? (s.agents ? "both" : "conversation") : "agents");
export const scopeKeys = (scope: Scope) => ({
  conversation: scope !== "agents",
  agents: scope !== "conversation",
});
export const SCOPES: { value: Scope; label: string }[] = [
  { value: "conversation", label: "Conversations only" },
  { value: "both", label: "Conversations and Work Item agents" },
  { value: "agents", label: "Work Item agents only" },
];

/** Hosts or tools typed one per line or comma-separated. */
export const listOf = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** `KEY=value` lines, for a custom server's env or headers. */
export const pairsOf = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("="))
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );

export function ScopePicker({
  scope,
  onChange,
}: {
  scope: Scope;
  onChange: (scope: Scope) => void;
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="font-semibold">Who reads it</legend>
      {SCOPES.map((option) => (
        <label key={option.value} className="flex items-center gap-2">
          <input
            type="radio"
            name="scope"
            checked={scope === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

export function ToolPicker({
  tools,
  picked,
  onChange,
}: {
  tools: string[];
  picked: Set<string>;
  onChange: (picked: Set<string>) => void;
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="font-semibold">Tools</legend>
      <p className="text-caption text-muted">
        A Conversation is offered only those its server marks read-only.
      </p>
      <div className="connector-tools">
        {tools.map((tool) => (
          <label key={tool} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={picked.has(tool)}
              onChange={(event) => {
                const next = new Set(picked);
                if (event.target.checked) next.add(tool);
                else next.delete(tool);
                onChange(next);
              }}
            />
            <code className="text-caption">{tool}</code>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal" aria-describedby={undefined}>
          <div className="modal-head">
            <Dialog.Title className="text-heading font-bold">
              {title}
            </Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              ✕
            </Dialog.Close>
          </div>
          <div className="modal-body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
