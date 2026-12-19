"use client";

import { useState, memo } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Copy, Lightbulb, Play, RotateCcw, Target, Timer } from "lucide-react";
import { citedClips, lessonText, type Exchange } from "@/lib/coach-chat";
import { formatDuration } from "@/lib/format";
import { CoachMarkdown } from "./coach-markdown";
import { CoachSources } from "./coach-sources";
import s from "./coach.module.css";

export const CoachAnswer = memo(function CoachAnswer({
  turn,
  pending,
  active,
  select,
  saved,
  save,
  retry,
  busy,
  hasGoal,
}: {
  turn: Exchange;
  pending: boolean;
  active: number | null;
  select: (turn: string, source: number | null) => void;
  saved: boolean;
  hasGoal: boolean;
  save: (turn: Exchange, source?: number) => Promise<void>;
  retry: (question: string) => void;
  busy: boolean;
}) {
  const { sources, lesson, notice } = turn.response;
  const [copy, setCopy] = useState<"ready" | "done" | "failed">("ready");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const cited = citedClips(turn.response);
  async function pin() {
    setSaving(true);
    setError("");
    try {
      await save(turn);
    } catch {
      setError("Couldn’t update your goal. Try again.");
    } finally {
      setSaving(false);
    }
  }
  async function copyLesson() {
    if (!lesson) return;
    try {
      await navigator.clipboard.writeText(lessonText(lesson));
      setCopy("done");
      setTimeout(() => setCopy("ready"), 2000);
    } catch {
      setCopy("failed");
    }
  }
  return (
    <article className={s.exchange} aria-label={"Question and answer about " + turn.question.slice(0, 65)}>
      <div className={s.question}>{turn.question}</div>
      <div className={s.response}>
        <div className={s.identity}>
          <span className={s.avatar} aria-hidden="true" />
          {turn.provider === "library" ? "Library search" : "Coach"}
          {pending && (
            <span className={s.working} role="status">
              <span className={s.pulse} />
              {!sources.length
                ? "Finding clips…"
                : lesson
                  ? "Writing…"
                  : "Reading " + sources.length + (sources.length === 1 ? " clip…" : " clips…")}
            </span>
          )}
        </div>
        {lesson && (
          <>
            <h2>{lesson.topic}</h2>
            {lesson.points.map((point, i) => {
              const source = sources[point.source - 1];
              if (!source) return null;
              const time = formatDuration(source.startSeconds);
              return (
                <div className={s.point} key={i}>
                  <CoachMarkdown text={point.detail} />{" "}
                  <button
                    type="button"
                    className={s.citation}
                    title={source.videoName}
                    aria-label={`Watch source ${point.source} at ${time}, ${source.videoName}`}
                    aria-expanded={active === point.source}
                    onClick={() => select(turn.id, active === point.source ? null : point.source)}
                  >
                    <Play size={11} fill="currentColor" /> {point.source} <span>·</span> {time}
                  </button>
                </div>
              );
            })}
            {(lesson.cue || lesson.drill) && (
              <div className={s.practice}>
                {lesson.cue && (
                  <div>
                    <h3>
                      <Lightbulb size={16} />
                      Remember this
                    </h3>
                    <CoachMarkdown text={lesson.cue} />
                  </div>
                )}
                {lesson.drill && (
                  <div>
                    <h3>
                      <Timer size={16} />
                      Try this next round
                    </h3>
                    <CoachMarkdown text={lesson.drill} />
                  </div>
                )}
              </div>
            )}
          </>
        )}
        {!pending && notice && (
          <p className={s.notice} role="status">
            {notice}
          </p>
        )}
        {!pending &&
          !lesson &&
          !notice &&
          (sources.length ? (
            <p>Choose a clip to watch the relevant moment, read the excerpt or set a training goal.</p>
          ) : (
            <div>
              <h2>No matching clips yet</h2>
              <p>
                Try naming the position and what your partner did. You can also check which videos have{" "}
                <Link href="/captions">searchable captions</Link>.
              </p>
            </div>
          ))}
        {sources.length > 0 && (!pending || active !== null) && (
          <CoachSources
            sources={sources}
            cited={cited}
            active={active}
            onSelect={(n) => select(turn.id, n)}
            onPin={!lesson && !pending ? (n) => save(turn, n) : undefined}
          />
        )}
        {!pending && (
          <div className={s.answerActions}>
            {lesson &&
              (saved ? (
                <Link className={s.saved} href="/train">
                  <Check size={15} /> Goal set · View on Today <ArrowUpRight size={14} />
                </Link>
              ) : (
                <button type="button" disabled={saving} className={s.save} onClick={() => void pin()}>
                  <Target size={15} />
                  {saving ? "Saving…" : hasGoal ? "Replace next class goal" : "Set as next class goal"}
                </button>
              ))}
            {lesson && (
              <button type="button" onClick={() => void copyLesson()} title="Copy lesson as Markdown">
                {copy === "done" ? <Check size={15} /> : <Copy size={15} />}{" "}
                {copy === "done" ? "Copied" : copy === "failed" ? "Try copying again" : "Copy"}
              </button>
            )}
            <button
              type="button"
              onClick={() => retry(turn.question)}
              disabled={busy}
              title="Edit this question before asking again"
            >
              <RotateCcw size={15} /> Edit question
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </article>
  );
});
