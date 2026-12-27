import { Icon } from "../../ui/icons";
import {
  type Automation,
  automationFacts,
  type Fact,
  triggerIcon,
  triggerText,
} from "./phone-automations";
import {
  AutomationSwitch,
  type useAutomationToggle,
} from "./automation-switch";

const FACT: Record<Fact["kind"], string | undefined> = {
  text: undefined,
  id: "font-mono",
  count: "whitespace-nowrap",
};

/** The facts line of a row, and the note of the details' head. */
export function AutomationFacts({ automation }: { automation: Automation }) {
  return automationFacts(automation).map(({ kind, text }) => (
    <span key={text} className={FACT[kind]}>
      {text}
    </span>
  ));
}

/** The automations on a phone (#44): a row opens the details, its switch does not. */
export function AutomationRows({
  automations,
  toggle,
  onOpen,
}: {
  automations: readonly Automation[];
  toggle: ReturnType<typeof useAutomationToggle>;
  onOpen: (name: string) => void;
}) {
  return (
    <ul aria-label="Factory automations">
      {automations.map((automation) => (
        <li key={automation.name} className="phone-row phone-item">
          <span
            className="phone-disc"
            data-on={automation.enabled || undefined}
            aria-hidden="true"
          >
            <Icon
              name={triggerIcon(automation.triggers[0]?.provider)}
              className="size-icon-rail"
            />
          </span>
          <div className="phone-row-body">
            <h2 className="thread-title">
              <button
                type="button"
                id={`automation-${automation.name}`}
                className="phone-item-open"
                onClick={() => onOpen(automation.name)}
              >
                <span className="phone-item-clamp">
                  {automation.displayName}
                </span>
              </button>
            </h2>
            <p className="phone-row-facts phone-item-clamp">
              {automation.description}
            </p>
            <ul className="thread-tags" aria-label="Triggers">
              {automation.triggers.map((trigger) => (
                <li
                  className="thread-tag font-mono"
                  key={JSON.stringify(trigger)}
                >
                  {triggerText(trigger)}
                </li>
              ))}
            </ul>
            <p className="phone-row-facts mt-1.5">
              <AutomationFacts automation={automation} />
            </p>
          </div>
          <AutomationSwitch automation={automation} toggle={toggle} />
        </li>
      ))}
    </ul>
  );
}
