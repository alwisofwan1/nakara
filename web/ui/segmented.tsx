import { type ReactNode, useId } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** The option's accessible name when `label` is not plain text. */
  name?: string;
}

/**
 * A row of mutually exclusive options: native radio buttons in a radio
 * group, so the browser gives one tab stop and the arrow keys move and
 * select. Each looks like a segment of one control.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className = "",
}: {
  /** The group's accessible name. */
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={`segmented ${className}`}
    >
      {options.map((option) => (
        <label key={option.value} className="segmented-option">
          <input
            type="radio"
            className="segmented-input"
            name={name}
            value={option.value}
            checked={option.value === value}
            aria-label={option.name}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}
