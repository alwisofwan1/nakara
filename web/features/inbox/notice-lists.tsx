import type { InboxDto, InboxLessonDto } from "../../../src/web/api.ts";
import {
  BudgetRow,
  ConnectorAlertRow,
  LessonRow,
  LoginRow,
  ReachRow,
  RulesRow,
} from "./notices";

/** How many notices wait besides the decisions of Work Items and the lessons. */
export const noticeCount = (data: InboxDto) =>
  data.reach.length +
  data.logins.length +
  data.budget.length +
  data.connectors.length +
  data.rules.length;

export function NoticeLists({ data }: { data: InboxDto }) {
  if (noticeCount(data) === 0) return null;
  return (
    <div className="inbox-notices">
      {data.reach.length > 0 && (
        <ul className="grid gap-2" aria-label="Wider reach">
          {data.reach.map((held) => (
            <li key={held.factory}>
              <ReachRow held={held} />
            </li>
          ))}
        </ul>
      )}
      {data.logins.length > 0 && (
        <ul className="grid gap-2" aria-label="Harness logins">
          {data.logins.map((login) => (
            <li key={login.harness}>
              <LoginRow login={login} />
            </li>
          ))}
        </ul>
      )}
      {data.connectors.length > 0 && (
        <ul className="grid gap-2" aria-label="Failing connectors">
          {data.connectors.map((alert) => (
            <li key={`${alert.factory}-${alert.connector}`}>
              <ConnectorAlertRow alert={alert} />
            </li>
          ))}
        </ul>
      )}
      {data.rules.length > 0 && (
        <ul className="grid gap-2" aria-label="Proposed rules">
          {data.rules.map((news) => (
            <li key={news.factory}>
              <RulesRow news={news} />
            </li>
          ))}
        </ul>
      )}
      {data.budget.length > 0 && (
        <ul className="grid gap-2" aria-label="Daily budget">
          {data.budget.map((held) => (
            <li key={held.factory}>
              <BudgetRow held={held} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LessonList({ lessons }: { lessons: InboxLessonDto[] }) {
  return (
    <ul className="inbox-lessons" aria-label="Lessons">
      {lessons.map((lesson) => (
        <li key={lesson.id}>
          <LessonRow lesson={lesson} />
        </li>
      ))}
    </ul>
  );
}
