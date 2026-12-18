"use client";

import { ArrowRight, Play, Search, Sparkles, Target as Aim } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api, request } from "@/lib/client-api";
import { formatDuration } from "@/lib/format";
import type { Target, TrainingSession } from "@/lib/training";
import type { CoachResponse } from "@/lib/coach";
import { providerName } from "./coach-settings";
import { Clip } from "./film-room";
import s from "./training.module.css";

export function clipHref(clip: { videoId: string; startSeconds: number }) {
  return `/library/${encodeURIComponent(clip.videoId)}?t=${clip.startSeconds}`;
}

export function StudyClip({ clip }: { clip: Target["clips"][number] }) {
  const player = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className={s.preview}>
      {clip.detail && <p>{clip.detail}</p>}
      <button type="button" aria-expanded={open} className={s.play} onClick={() => setOpen(!open)}>
        <Play size={14} />
        <span>{formatDuration(clip.startSeconds)}</span>
        {clip.videoName}
      </button>
      {open && (
        <>
          <Clip
            playerRef={player}
            videoId={clip.videoId}
            start={clip.startSeconds}
            label={clip.videoName}
            stop={clip.endSeconds && clip.endSeconds > clip.startSeconds ? clip.endSeconds : undefined}
          />
          <Link className={s.link} href={clipHref(clip)}>
            Open in study player
          </Link>
        </>
      )}
    </div>
  );
}

/** The dashboard never consumes AI quota or includes private notes. */
export function RelatedClips({ topic }: { topic: string }) {
  const [matches, setMatches] = useState<CoachResponse["sources"]>([]);
  useEffect(() => {
    const controller = new AbortController();
    request<CoachResponse>("/api/coach", {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({
        action: "lesson",
        provider: "library",
        question: topic,
        includeNotes: false,
        context: "",
      }),
    })
      .then((data) => {
        if (!controller.signal.aborted) setMatches(data.sources.slice(0, 2));
      })
      .catch(() => {
        /* The full search is still available. */
      });
    return () => controller.abort();
  }, [topic]);
  if (!matches.length) return null;
  return (
    <div className={s.stack}>
      <span className={s.caption}>Related clips · {topic}</span>
      {matches.map((clip, i) => (
        <StudyClip key={i} clip={clip} />
      ))}
    </div>
  );
}

export function CoachPanel({
  provider,
  initial,
  sessions,
  pin,
}: {
  provider: string;
  initial: string;
  sessions: TrainingSession[];
  pin: (t: Target) => Promise<void>;
}) {
  const [text, setText] = useState(initial);
  const [notes, setNotes] = useState(false);
  const [history, setHistory] = useState(false);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState<(CoachResponse & { question: string }) | null>(null);
  const [focused, setFocused] = useState<string[]>([]);
  const ai = provider !== "library";
  const lesson = answer?.lesson;
  const prompts = [
    "I keep getting knee-cut in open guard",
    "They pull their elbow out of my shoulder crunch",
    "How can I escape mount in no-gi?",
  ];
  async function perform(label: string, work: () => Promise<void>) {
    setPending(label);
    setError("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending("");
    }
  }
  async function ask() {
    const question = text.trim();
    if (question.length < 2 || pending) return;
    setAnswer(null);
    await perform("search", async () => {
      const context =
        ai && history
          ? sessions
              .slice(0, 4)
              .map((x) => x.context + " • " + x.observations.map((o) => o.topic + " " + o.outcome).join(", "))
              .join("\n")
              .slice(0, 1500)
          : "";
      const result = await request<CoachResponse>("/api/coach", {
        method: "POST",
        body: JSON.stringify({ action: "lesson", provider, question, includeNotes: notes, context }),
      });
      setAnswer({ ...result, question });
    });
  }
  const order = answer
    ? [...new Set([...(lesson?.points.map((p) => p.source - 1) ?? []), ...answer.sources.map((_, i) => i)])]
    : [];
  async function saveTarget(indices: number[]) {
    if (!answer) return;
    await perform("pin", () =>
      pin({
        topic: lesson?.topic ?? answer.question.slice(0, 160),
        cue: lesson?.cue ?? "",
        drill: lesson?.drill ?? "",
        clips: indices.map((i) => {
          const { videoId, videoName, sectionId, startSeconds, endSeconds } = answer.sources[i];
          const detail = lesson?.points
            .filter((p) => p.source === i + 1)
            .map((p) => p.detail)
            .join(" ")
            .slice(0, 2000);
          return { videoId, videoName, sectionId, startSeconds, endSeconds, detail };
        }),
      }),
    );
  }
  return (
    <div className={s.stack}>
      <section className={s.panel}>
        <h2>What happened on the mat?</h2>
        <textarea
          className="text-area"
          maxLength={800}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void ask();
            }
          }}
          aria-label="Training question"
          placeholder="I get to bottom half guard and they flatten me before I can get an underhook…"
        />
        <div className={s.between}>
          <div className={s.actions}>
            <label>
              <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} /> Include
              video notes
            </label>
            {ai && sessions.length > 0 && (
              <label>
                <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} /> Use
                recent results
              </label>
            )}
          </div>
          <button
            className="button button--primary"
            disabled={!!pending || text.trim().length < 2}
            onClick={() => void ask()}
          >
            {ai ? <Sparkles size={15} /> : <Search size={15} />}
            {pending === "search" ? "Searching…" : ai ? "Build a lesson" : "Find clips"}
          </button>
        </div>
        <small>
          {ai
            ? `${providerName(provider)} uses your question and matching library excerpts${notes ? ", including matching notes" : ""}${history ? " plus results from your last four sessions" : ""}. Video stays in Drive.`
            : "Search divisions, tags and transcripts. Connect ChatGPT in Coach settings for a lesson and drill."}
        </small>
      </section>
      {error && (
        <p role="alert" className="composer-error">
          {error}
        </p>
      )}
      {!answer && !pending && (
        <section className={s.list}>
          <span className={s.caption}>Try a question</span>
          {prompts.map((q) => (
            <button key={q} className={s.rowButton} onClick={() => setText(q)}>
              {q}
              <ArrowRight size={16} />
            </button>
          ))}
        </section>
      )}
      {answer && (
        <div aria-live="polite" className={s.stack}>
          {answer.notice && <p className={s.notice}>{answer.notice}</p>}
          {lesson && (
            <section className={s.panel}>
              <span className={s.caption}>From your library</span>
              <h2>{lesson.topic}</h2>
              {lesson.points.map((p, i) => (
                <p key={i}>
                  {p.detail}{" "}
                  <a href={"#clip-" + p.source} className={s.reference}>
                    [{p.source}]
                  </a>
                </p>
              ))}
              <div className={s.inset}>
                <strong>{lesson.cue}</strong>
                <p>{lesson.drill}</p>
              </div>
              <div>
                <button
                  className="button button--primary"
                  disabled={!!pending}
                  onClick={() => void saveTarget([...new Set(lesson.points.map((p) => p.source - 1))])}
                >
                  <Aim size={15} /> Train this next
                </button>
              </div>
            </section>
          )}
          <section className={s.list}>
            <h2>{answer.sources.length ? "Watch the clips" : "No matching clips"}</h2>
            <small>
              {answer.sources.length
                ? answer.question
                : "Try naming the guard, pass, grip or reaction. You can also check caption coverage in Captions."}
            </small>
            {order.map((i) => {
              const clip = answer.sources[i];
              const id = clip.sectionId;
              return (
                <article id={"clip-" + (i + 1)} className={s.source} key={i}>
                  <span className={s.caption}>
                    [{i + 1}] {clip.kind} · {clip.path.slice(1, -1).join(" / ")}
                  </span>
                  <StudyClip clip={clip} />
                  <details>
                    <summary>Read excerpt</summary>
                    <p>{clip.snippet}</p>
                  </details>
                  <div className={s.actions}>
                    {!lesson && (
                      <button
                        disabled={!!pending}
                        className="button button--secondary"
                        onClick={() => void saveTarget([i])}
                      >
                        Train this next
                      </button>
                    )}
                    {id && (
                      <button
                        className="text-button"
                        disabled={!!pending || focused.includes(id)}
                        onClick={() =>
                          void perform("focus", async () => {
                            await api.saveSection(clip.videoId, { id, focused: true });
                            setFocused((f) => [...f, id]);
                          })
                        }
                      >
                        {focused.includes(id) ? "In Focus" : "Add division to Focus"}
                      </button>
                    )}
                    <Link
                      className="text-button"
                      href={`/train?tab=review&compare=1&video=${encodeURIComponent(clip.videoId)}&t=${clip.startSeconds}`}
                    >
                      Compare with a roll
                    </Link>
                  </div>
                </article>
              );
            })}
          </section>
        </div>
      )}
    </div>
  );
}
