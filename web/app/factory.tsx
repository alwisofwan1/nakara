import { useQuery } from "@tanstack/react-query";
import { factoriesQuery } from "../lib/api";
import { factories } from "./runtime";

/** The registered factories, refreshed as they are renamed or deleted. */
export const useFactories = () => useQuery(factoriesQuery).data;

/** A factory's avatar: its initial on its color. */
export function FactoryAvatar({
  name,
  color,
  size,
}: {
  name: string;
  color: string;
  /** "md" in the channel header. */
  size?: "md";
}) {
  return (
    <span
      className={
        size ? `factory-avatar factory-avatar-${size}` : "factory-avatar"
      }
      style={color ? { backgroundColor: color } : undefined}
      aria-hidden="true"
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

/** The status pill beside a paused factory's name. */
export function PausedChip() {
  return (
    <span
      className="status-pill bg-bad-soft text-bad"
      title="Paused: new Work Items wait in Intake until you resume."
    >
      Paused
    </span>
  );
}

/** A ?factory= search value: a registered factory's slug, or none. */
export const factorySearch = (value: unknown): string | undefined =>
  factories.find((f) => f.slug === value)?.slug;

/** The factory filter of the pages that span factories; hidden while only one exists. */
export function FactoryFilter({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (slug: string | undefined) => void;
}) {
  const factories = useFactories();
  if (factories.length < 2) return null;
  return (
    <label className="flex items-center gap-2 text-meta text-muted">
      Factory
      <select
        aria-label="Factory"
        className="rounded-control border border-line bg-bg px-2 py-1 text-meta text-text max-drawer:text-phone-message"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        <option value="">All factories</option>
        {factories.map((factory) => (
          <option key={factory.slug} value={factory.slug}>
            {factory.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Which factory a row belongs to; nothing while only one factory exists. */
export function FactoryTag({ slug }: { slug: string }) {
  const factories = useFactories();
  const factory = factories.find((f) => f.slug === slug);
  if (factories.length < 2 || !factory) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-meta text-muted">
      <FactoryAvatar name={factory.name} color={factory.avatarColor} />
      {factory.name}
    </span>
  );
}
