/** A labelled row of an agent form; `inherited` marks a value agentDefaults supplies. */
export function DetailRow({
  label,
  hint,
  inherited,
  plain,
  children,
}: {
  label: string;
  hint?: string;
  inherited?: boolean;
  /** Only shown, never edited: a phone keeps it on one line. */
  plain?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="detail-row" data-plain={plain || undefined}>
      <dt>
        <span className="detail-label">
          {label}
          {inherited && <span className="agent-chip">Default</span>}
        </span>
        {hint && <span className="field-hint">{hint}</span>}
      </dt>
      <dd>{children}</dd>
    </div>
  );
}
