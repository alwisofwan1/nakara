import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import type { LessonsDto } from "../../src/web/api.ts";
import { useToast } from "../app/toast";
import { sortLessons } from "../features/activity/lessons";
import { lessonProblem, linesOf } from "../features/lessons/lesson-edit";
import { changeLessons, lessonsQuery } from "../lib/api";
import { EmptyState } from "../ui/empty-state";

export const Route = createFileRoute("/f/$slug/lessons")({
  // Started, not awaited: the page shows its frame and its own loading state.
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(lessonsQuery(params.slug));
  },
  component: LessonsPage,
  staticData: { title: "Lessons" },
});

type Lesson = LessonsDto["lessons"][number];

/** Saves an edit, a join or a removal, and reads the lists that show lessons again. */
function useLessonsChange(slug: string, done: string, onDone: () => void) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (change: { ids: number[]; lines: string[] }) =>
      changeLessons(slug, change),
    onSuccess: () => {
      toast({ title: done, description: slug, tone: "ok" });
      onDone();
    },
    onSettled: () => {
      for (const queryKey of [
        ["factories", slug, "lessons"],
        ["activity"],
        ["definition"],
      ])
        void client.invalidateQueries({ queryKey });
    },
  });
}

/**
 * The lessons the working agents of the factory get in their prompt: the Operator
 * edits one, joins several into one, or removes what no longer holds.
 */
function LessonsPage() {
  const { slug } = Route.useParams();
  const { data, error } = useQuery(lessonsQuery(slug));
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [joining, setJoining] = useState(false);
  const lessons = sortLessons(data?.lessons ?? []) as Lesson[];
  // A lesson removed elsewhere is no longer picked.
  const chosen = lessons.filter((lesson) => picked.has(lesson.id));
  const clear = () => {
    setPicked(new Set());
    setJoining(false);
  };
  return (
    <section className="grid gap-5">
      <div className="page-head">
        <div>
          <h1 className="page-name text-page-title font-semibold">Lessons</h1>
          <p className="page-description">
            The agents that do the work get these in their prompt. Join lessons
            that say the same, and remove one that a lint rule or a test now
            holds.
          </p>
        </div>
        {data && (
          <p
            className="lessons-used"
            data-full={data.used >= data.cap || data.chars >= data.maxChars}
          >
            <strong>{data.used}</strong> of {data.cap} lessons ·{" "}
            <strong>{data.chars.toLocaleString("en-US")}</strong> of{" "}
            {data.maxChars.toLocaleString("en-US")} characters
          </p>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error.message}
        </p>
      )}
      {!data && !error && (
        <p className="text-meta text-muted" role="status">
          Loading…
        </p>
      )}
      {data?.used === 0 && (
        <EmptyState icon="sparkles" title="No lessons yet">
          After a review asks for changes, a proposed lesson waits in the Inbox.
        </EmptyState>
      )}
      {chosen.length > 0 && !joining && (
        <div className="lessons-bar" role="status">
          <span>{chosen.length} selected</span>
          <button
            type="button"
            className="primary"
            disabled={chosen.length < 2}
            title={chosen.length < 2 ? "Select one more to join" : undefined}
            onClick={() => setJoining(true)}
          >
            Join into one
          </button>
          <button type="button" className="ghost" onClick={clear}>
            Clear
          </button>
        </div>
      )}
      {joining && chosen.length > 1 && (
        <section className="lesson-join" aria-label="Join lessons">
          <h2 className="text-title">Join {chosen.length} lessons into one</h2>
          <LessonEditor
            slug={slug}
            lessons={chosen}
            save="Join"
            done="Lessons joined."
            onClose={clear}
          />
        </section>
      )}
      {lessons.length > 0 && (
        <ul className="lesson-list" aria-label="Lessons">
          {lessons.map((lesson) => (
            <LessonItem
              key={lesson.id}
              slug={slug}
              lesson={lesson}
              picked={picked.has(lesson.id)}
              locked={joining}
              onPick={(on) => {
                const next = new Set(picked);
                if (on) next.add(lesson.id);
                else next.delete(lesson.id);
                setPicked(next);
              }}
            />
          ))}
        </ul>
      )}
      {data && data.loose.length > 0 && (
        <section className="grid gap-2" aria-label="Written by hand">
          <h2 className="text-title">Written by hand</h2>
          <p className="text-meta text-muted">
            Lines of <code>skills/learnings/SKILL.md</code> that no approved
            lesson holds. Each counts as one lesson. Change them in the
            Definition's folder.
          </p>
          <ul className="lesson-loose">
            {data.loose.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: The file's own order; lines may repeat.
              <li key={index}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

function LessonItem({
  slug,
  lesson,
  picked,
  locked,
  onPick,
}: {
  slug: string;
  lesson: Lesson;
  picked: boolean;
  locked: boolean;
  onPick: (on: boolean) => void;
}) {
  const [mode, setMode] = useState<"edit" | "remove" | null>(null);
  const remove = useLessonsChange(slug, "Lesson removed.", () => {});
  const name = lesson.lines[0] ?? "";
  const times = lesson.recurrences;
  return (
    <li className="lesson" data-picked={picked || undefined}>
      <input
        type="checkbox"
        className="lesson-pick"
        aria-label={`Select: ${name}`}
        checked={picked}
        disabled={locked}
        onChange={(event) => onPick(event.target.checked)}
      />
      <div className="lesson-body flex-1">
        {mode === "edit" ? (
          <LessonEditor
            slug={slug}
            lessons={[lesson]}
            save="Save"
            done="Lesson saved."
            onClose={() => setMode(null)}
          />
        ) : (
          <ul className="lesson-lines">
            {lesson.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <p className="lesson-facts">
          <span data-repeats={times > 0 || undefined}>
            {times === 0
              ? "Has not come back"
              : `Came back ${times} ${times === 1 ? "time" : "times"}`}
          </span>
          <Link to="/items/$itemId" params={{ itemId: String(lesson.itemId) }}>
            From #{lesson.itemId}
          </Link>
          {lesson.suggestCheck && (
            <span>A lint rule or test could hold it</span>
          )}
        </p>
        <details className="lesson-why">
          <summary>Why this lesson exists</summary>
          <p>{lesson.mistake}</p>
        </details>
        {mode === "remove" && (
          <div className="lesson-confirm">
            <p className="text-meta">
              Agents stop getting this lesson. Remove it?
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate({ ids: [lesson.id], lines: [] })}
              >
                Remove lesson
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => setMode(null)}
              >
                Keep
              </button>
            </div>
            {remove.error && (
              <p className="form-error" role="alert">
                {remove.error.message}
              </p>
            )}
          </div>
        )}
      </div>
      {mode === null && !locked && (
        <div className="lesson-actions">
          <button
            type="button"
            className="ghost"
            aria-label={`Edit: ${name}`}
            onClick={() => setMode("edit")}
          >
            Edit
          </button>
          <button
            type="button"
            className="ghost"
            aria-label={`Remove: ${name}`}
            onClick={() => setMode("remove")}
          >
            Remove
          </button>
        </div>
      )}
    </li>
  );
}

/** One lesson's text; joining starts from every line of the chosen ones. */
function LessonEditor({
  slug,
  lessons,
  save,
  done,
  onClose,
}: {
  slug: string;
  lessons: Lesson[];
  save: string;
  done: string;
  onClose: () => void;
}) {
  const id = useId();
  // Fixed when it opens, so a live update never changes what is being joined.
  const [ids] = useState(() => lessons.map((lesson) => lesson.id));
  const [text, setText] = useState(() =>
    lessons.flatMap((lesson) => lesson.lines).join("\n"),
  );
  const change = useLessonsChange(slug, done, onClose);
  const problem = lessonProblem(text);
  return (
    <form
      className="grid gap-2"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!problem) change.mutate({ ids, lines: linesOf(text) });
      }}
    >
      <label className="field-label" htmlFor={id}>
        Lines for every agent
        <span className="field-hint">one per line, at most 3</span>
      </label>
      <textarea
        id={id}
        className="input lesson-input"
        rows={3}
        value={text}
        aria-describedby={problem ? `${id}-problem` : undefined}
        onChange={(event) => setText(event.target.value)}
      />
      {problem && (
        <p id={`${id}-problem`} className="text-meta text-bad" role="status">
          {problem}
        </p>
      )}
      {change.error && (
        <p className="form-error" role="alert">
          {change.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          className="primary"
          disabled={Boolean(problem) || change.isPending}
        >
          {save}
        </button>
        <button type="button" className="ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
