"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  BookOpen,
  Brain,
  CalendarDays,
  ChevronRight,
  GitFork,
  NotebookPen,
  Play,
  MessagesSquare,
  Target as Aim,
  X,
} from "lucide-react";
import { api, type GameEntry, type LibraryDivision, type PlanDetail } from "@/lib/client-api";
import type { ProviderStatus } from "@/lib/coach-auth";
import { formatDate, formatDuration } from "@/lib/format";
import {
  matchGame,
  outcomeNames,
  targetId,
  topicKey,
  trainingTrends,
  type Observation,
  type Target,
} from "@/lib/training";
import { useTrainingItems } from "@/lib/training-client";
import { AppHeader } from "./app-header";
import { clipHref, StudyClip, RelatedClips } from "./study-clip";
import { CoachSettings, useCoachProvider } from "./coach-settings";
import { JournalHistory, LogSession } from "./training-journal";
import { FilmRoom } from "./film-room";
import { LoadingState } from "./ui";
import s from "./training.module.css";

const tabs = [
  { key: "today", name: "Today", icon: CalendarDays },
  { key: "journal", name: "Journal", icon: NotebookPen },
  { key: "review", name: "Video review", icon: Brain },
];
type Trends = ReturnType<typeof trainingTrends>;

function fromDivision(d: LibraryDivision): Target {
  return {
    topic: d.label.slice(0, 160),
    cue: "",
    drill: "",
    clips: [
      {
        videoId: d.videoId,
        videoName: d.video.name,
        startSeconds: d.startSeconds,
        endSeconds: d.endSeconds,
        sectionId: d.id,
      },
    ],
  };
}

function pickTarget(
  pinned: Target | undefined,
  focus: LibraryDivision[],
  trends: Trends,
  plan?: PlanDetail,
): { target: Target; source: string } {
  if (pinned) return { target: pinned, source: "Your next class" };
  const gap = trends.find((t) => t.recent[0] !== "hit" && (t.missed >= 2 || t.absent >= 2));
  if (gap)
    return {
      source: "From your recent sessions",
      target: {
        topic: gap.topic,
        clips: [],
        cue:
          gap.recent[0] === "absent"
            ? "Ask for a positional start so you get a chance to try this."
            : "Notice the first point where your partner stops you.",
        drill:
          "Start one step before the exchange. Reset after a clean attempt and compare what changes on the next one.",
      },
    };
  const stage = plan?.stages.find((s) => s.steps.some((t) => t.role !== "concept" && !t.practiceCount));
  const drill = stage?.steps.find((t) => t.role !== "concept" && !t.practiceCount);
  if (focus[0]) {
    const target = fromDivision(focus[0]);
    const test = plan?.stages.find((st) => st.steps.some((step) => step.sectionId === focus[0].id))?.matTest;
    target.drill = test ?? "";
    return { target, source: "From Focus" };
  }
  if (stage && drill) {
    return {
      source: plan!.plan.name,
      target: {
        topic: stage.name.slice(0, 160),
        cue: (stage.intent ?? "").slice(0, 500),
        drill: (stage.matTest ?? "").slice(0, 800),
        clips: [
          {
            videoId: drill.videoId,
            videoName: drill.video.name,
            sectionId: drill.sectionId,
            startSeconds: drill.startSeconds,
            endSeconds: drill.endSeconds,
          },
        ],
      },
    };
  }
  return {
    source: "Suggested starting point",
    target: {
      topic: "First grip from open guard",
      cue: "Can you establish a grip within three seconds of landing in guard?",
      drill: "Start seated opposite your partner. Race for the first grip and reset. Repeat from both sides.",
      clips: [],
    },
  };
}

function TrendsPanel({ trends }: { trends: Trends }) {
  return (
    <aside className={s.list}>
      <h2>What keeps coming up?</h2>
      {!trends.length ? (
        <p>Log results from positional rounds, live rolls or competition to spot recurring problems here.</p>
      ) : (
        <>
          <small>Last 12 sessions, excluding drills. Choose a topic to ask Coach about it.</small>
          {trends.slice(0, 6).map((t) => (
            <Link key={t.topic} className={s.rowButton} href={"/coach?ask=" + encodeURIComponent(t.topic)}>
              <div className={s.topic}>
                <strong>{t.topic}</strong>
                <small>
                  {t.hit} worked · {t.missed} missed · {t.absent} no chance
                </small>
                <div className={s.timeline} aria-label="Oldest to newest results">
                  {[...t.recent].reverse().map((o, i) => (
                    <span key={i} title={outcomeNames[o]} aria-label={outcomeNames[o]} className={s[o]} />
                  ))}
                </div>
              </div>
              <ChevronRight size={15} />
            </Link>
          ))}
        </>
      )}
    </aside>
  );
}

function TargetEditor({
  initial,
  pin,
  close,
}: {
  initial: Target;
  pin: (target: Target) => Promise<void>;
  close: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <section className={s.panel}>
      <div className={s.between}>
        <h2>Next class</h2>
        <button className="icon-button" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <label>
        Objective
        <input
          className="text-input"
          value={value.topic}
          maxLength={160}
          onChange={(e) => setValue({ ...value, topic: e.target.value })}
        />
      </label>
      <label>
        Cue
        <input
          className="text-input"
          value={value.cue}
          maxLength={500}
          onChange={(e) => setValue({ ...value, cue: e.target.value })}
        />
      </label>
      <label>
        Partner drill or mat test
        <textarea
          className="text-area"
          value={value.drill}
          maxLength={800}
          onChange={(e) => setValue({ ...value, drill: e.target.value })}
        />
      </label>
      {value.clips.map((c, i) => (
        <div key={i} className={s.between}>
          <small>
            {c.videoName} · {formatDuration(c.startSeconds)}
          </small>
          <button
            className="text-button"
            onClick={() => setValue({ ...value, clips: value.clips.filter((_, j) => j !== i) })}
          >
            Remove clip
          </button>
        </div>
      ))}
      <button
        className="button button--primary"
        disabled={busy || !value.topic.trim()}
        onClick={async () => {
          setBusy(true);
          try {
            await pin(value);
            close();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Set objective
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function TrainingClient({ status, mode }: { status: ProviderStatus; mode?: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const tab = tabs.find((t) => t.key === params.get("tab"))?.key ?? "today";
  const { provider, choose } = useCoachProvider(status, mode);
  const journal = useTrainingItems("session");
  const goal = useTrainingItems("target");
  const [focus, setFocus] = useState<LibraryDivision[]>([]);
  const [game, setGame] = useState<GameEntry[]>([]);
  const [plan, setPlan] = useState<PlanDetail>();
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Observation | null>(null);
  useEffect(() => {
    let active = true;
    Promise.allSettled([
      api.game().then((rows) => {
        if (active) setGame(rows);
      }),
      api.divisions("focus").then((rows) => {
        if (active) setFocus(rows.sections);
      }),
      api.plans().then(async (plans) => {
        if (plans[0]) {
          const detail = await api.plan(plans[0].slug);
          if (active) setPlan(detail);
        }
      }),
    ]).then((outcomes) => {
      if (active) {
        if (outcomes.some((r) => r.status === "rejected"))
          setError("Some training suggestions couldn’t load. Try reloading.");
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, []);
  const records = [...journal.items].sort(
    (a, b) => Date.parse(b.data.trainedAt) - Date.parse(a.data.trainedAt),
  );
  const sessions = records.map((i) => i.data);
  const trends = trainingTrends(sessions);
  const pinned = goal.items[0]?.data;
  const { target, source } = pickTarget(pinned, focus, trends, plan);
  const previous = trends.find((t) => topicKey(t.topic) === topicKey(target.topic))?.recent[0];
  const recentMiss = sessions[0]?.observations.find((o) => o.outcome === "missed");
  const busy = loading || journal.loading || goal.loading;
  async function pin(value: Target) {
    await goal.save(value, targetId);
    setEditing(false);
    router.push("/train");
  }
  function log(outcome: Observation["outcome"]) {
    // A clip can demonstrate the opponent's counter. Only link by technique.
    setResult({ topic: target.topic, outcome, entryId: matchGame(target.topic, game) });
    router.push("/train?tab=journal");
  }
  const problem = error || goal.error || journal.error;

  return (
    <div className="app-page">
      <AppHeader />
      <main className={s.main}>
        <div className={s.heading}>
          <div className={s.intro}>
            <h1>{tab === "journal" ? "Training journal" : tab === "review" ? "Video review" : "Training"}</h1>
            <p>
              {tab === "journal"
                ? "Record what happened in each round and track what works."
                : tab === "review"
                  ? "Test a decision at a timestamp or compare your roll with an instructional."
                  : "Pick one thing to practice, then log how it went after class."}
            </p>
          </div>
          {tab === "journal" ? (
            <CoachSettings provider={provider} choose={choose} status={status} />
          ) : (
            <Link className="button button--primary" href="/coach">
              <MessagesSquare size={16} /> Ask Coach
            </Link>
          )}
        </div>
        <nav className={s.tabs} aria-label="Training">
          {tabs.map((t) => (
            <Link
              key={t.key}
              href={t.key === "today" ? "/train" : "/train?tab=" + t.key}
              aria-current={tab === t.key ? "page" : undefined}
            >
              <t.icon size={15} />
              {t.name}
            </Link>
          ))}
        </nav>
        {problem && (
          <p className={s.notice} role="alert">
            {problem}
          </p>
        )}
        {tab === "today" &&
          (busy ? (
            <LoadingState label="Finding your next objective…" />
          ) : (
            <div className={s.grid}>
              <div className={s.stack}>
                {editing ? (
                  <TargetEditor initial={target} close={() => setEditing(false)} pin={pin} />
                ) : (
                  <section className={s.feature}>
                    <div className={s.between}>
                      <span className={s.caption}>
                        <Aim size={15} />
                        {source}
                      </span>
                      <button className="text-button" onClick={() => setEditing(true)}>
                        Edit objective
                      </button>
                    </div>
                    <h2>{target.topic}</h2>
                    {target.cue && <p>{target.cue}</p>}
                    {target.drill && (
                      <div className={s.inset}>
                        <strong>Mat test</strong>
                        <p>{target.drill}</p>
                      </div>
                    )}
                    {previous && (
                      <small>
                        Last result · {outcomeNames[previous]}
                        {previous === "absent" ? " · Ask to start here next round." : ""}
                      </small>
                    )}
                    {target.clips.map((c, i) => (
                      <StudyClip key={clipHref(c) + "/" + i} clip={c} />
                    ))}
                    {!target.clips.length && <RelatedClips key={target.topic} topic={target.topic} />}
                    <div className={s.actions}>
                      <Link
                        className="button button--primary"
                        href={
                          "/coach?ask=" +
                          encodeURIComponent(`How should I practice ${target.topic} in my next class?`)
                        }
                      >
                        <MessagesSquare size={15} />
                        Ask about this goal
                      </Link>
                      {!pinned ? (
                        <button
                          className="text-button"
                          onClick={() => void pin(target).catch((e) => setError(e.message))}
                        >
                          Keep for next class
                        </button>
                      ) : (
                        <button
                          className="text-button"
                          onClick={() => void goal.remove(targetId).catch((e) => setError(e.message))}
                        >
                          Clear objective
                        </button>
                      )}
                    </div>
                  </section>
                )}
                <section className={s.panel}>
                  <div className={s.between}>
                    <h2>How did it go?</h2>
                    <Link className="text-button" href="/train?tab=journal">
                      Write a note <ArrowRight size={14} />
                    </Link>
                  </div>
                  <small>
                    Choose a result to start a journal entry for this goal. You can edit it before saving.
                  </small>
                  <div className={s.options}>
                    {(Object.keys(outcomeNames) as Observation["outcome"][]).map((o) => (
                      <button key={o} className="button button--secondary" onClick={() => log(o)}>
                        {outcomeNames[o]}
                      </button>
                    ))}
                  </div>
                  {sessions[0] && <small>Last session · {formatDate(sessions[0].trainedAt)}</small>}
                </section>
                {!!focus.length && (
                  <section className={s.list}>
                    <div className={s.between}>
                      <h2>From Focus</h2>
                      <Link className="text-button" href="/focus">
                        All {focus.length} <ArrowRight size={14} />
                      </Link>
                    </div>
                    {focus.slice(0, 3).map((d) => (
                      <div className={s.source} key={d.id}>
                        <Link className={s.play} href={clipHref(d)}>
                          <Play size={13} />
                          <span>{formatDuration(d.startSeconds)}</span>
                          {d.label}
                        </Link>
                        <div>
                          <button
                            className="text-button"
                            onClick={() => void pin(fromDivision(d)).catch((e) => setError(e.message))}
                          >
                            Train this next
                          </button>
                        </div>
                      </div>
                    ))}
                  </section>
                )}
              </div>
              <div className={s.stack}>
                <TrendsPanel trends={trends} />
                <section className={s.list}>
                  <Link className={s.rowButton} href="/train?tab=review">
                    <Brain size={16} />
                    Review decisions &amp; rolls
                    <ChevronRight size={15} />
                  </Link>
                  <Link className={s.rowButton} href="/game">
                    <GitFork size={16} />
                    Map my game
                    <ChevronRight size={15} />
                  </Link>
                  <Link className={s.rowButton} href="/library">
                    <BookOpen size={16} />
                    Open video library
                    <ChevronRight size={15} />
                  </Link>
                </section>
              </div>
            </div>
          ))}
        {tab === "journal" && (
          <div className={s.grid}>
            <div className={s.stack}>
              <LogSession
                initial={result ? [result] : []}
                game={game}
                provider={provider}
                disabled={journal.loading || !!journal.error}
                save={async (data, id) => {
                  await journal.save(data, id);
                  setResult(null);
                }}
              />
              {recentMiss && <RelatedClips key={recentMiss.topic} topic={recentMiss.topic} />}
              <JournalHistory items={records} remove={journal.remove} />
            </div>
            <TrendsPanel trends={trends} />
          </div>
        )}
        {tab === "review" && <FilmRoom />}
      </main>
    </div>
  );
}
