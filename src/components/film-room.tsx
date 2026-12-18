"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Bookmark, Check, ChevronRight, Film as FilmIcon, Pause, Pencil, Play, Plus, RotateCcw, SplitSquareHorizontal, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { api } from "@/lib/client-api";
import {
  comparisonSchema, filmsFromLibrary, formatMark, gradeQuiz, nextIntervalDays, parseMark, pauseAtDecision,
  quizSchema, starterQuizzes, type Comparison, type Film, type Quiz,
} from "@/lib/film-room";
import { useTrainingItems } from "@/lib/training-client";
import { ErrorState, LoadingState } from "./ui";
import styles from "./film-room.module.css";

type PlayerRef = RefObject<HTMLVideoElement | null>;
type Selection = { films: Film[]; videoId: string; time: number };
type Saved<T> = { id: string; data: T };

function message(error: unknown) {
  return error instanceof Error ? error.message : "Couldn’t save this change. Please try again.";
}

function VideoPicker({ films, id, label, select }: {
  films: Film[]; id: string; label: string; select: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [changing, setChanging] = useState(false);
  const selected = films.find((film) => film.id === id);
  if (selected && !changing) {
    return (
      <div className={styles.between}>
        <div className={styles.copy}>
          <strong>{selected.name}</strong>
          <small>{selected.folder}</small>
        </div>
        <button className="text-button" onClick={() => setChanging(true)}>Change</button>
      </div>
    );
  }
  const terms = query.trim().toLowerCase().split(/\s+/);
  const results = films.filter((film) => {
    const path = (film.folder + " " + film.name).toLowerCase();
    return terms.every((term) => path.includes(term));
  });
  return (
    <div className={styles.stack}>
      {id && !selected && <small>This video is missing from Drive. Choose another clip.</small>}
      <div className={styles.row}>
        <input type="search" className="text-input" aria-label={label} placeholder={label}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        {selected && <button className="text-button" onClick={() => setChanging(false)}>Cancel</button>}
      </div>
      <div className={styles.matches}>
        {results.map((film) => (
          <button key={film.id} onClick={() => { select(film.id); setQuery(""); setChanging(false); }}>
            <span className={styles.copy}>
              <strong>{film.name}</strong>
              <small>{film.folder}</small>
            </span>
            <ChevronRight size={14} />
          </button>
        ))}
        {!results.length && <p>No matching videos in this library.</p>}
      </div>
    </div>
  );
}

// Only the media element sees a temporary playback URL. Reviewing a clip never
// overwrites the study player's saved position for the full instructional.
export function Clip({ playerRef, videoId, file, start, stop, speed = 1, muted = false, label, onDuration }: {
  playerRef: PlayerRef; videoId?: string; file?: File; start: number; stop?: number;
  speed?: number; muted?: boolean; label: string; onDuration?: (duration: number) => void;
}) {
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [captionId, setCaptionId] = useState<string | null>(null);
  useEffect(() => {
    const video = playerRef.current;
    if (!video) return;
    const controller = new AbortController();
    const local = file && URL.createObjectURL(file);
    if (local) video.src = local;
    else if (videoId) {
      fetch(`/api/videos/${encodeURIComponent(videoId)}/playback`, {
        signal: controller.signal, cache: "no-store",
      }).then(async (response) => {
        if (!response.ok) throw new Error(response.status === 401
          ? "Sign in again to play this clip." : "Couldn’t open that video. Check your Drive sync.");
        const { src, hasCaptions } = await response.json();
        if (!controller.signal.aborted) {
          setCaptionId(hasCaptions ? videoId : null);
          video.src = src;
        }
      }).catch((reason) => {
        if (!controller.signal.aborted) setError(message(reason));
      });
    }
    return () => {
      controller.abort();
      video.removeAttribute("src");
      video.load();
      if (local) URL.revokeObjectURL(local);
    };
  }, [playerRef, file, videoId, reload]);

  useEffect(() => {
    if (playerRef.current) playerRef.current.playbackRate = speed;
  }, [playerRef, speed]);

  return (
    <div className={styles.stack}>
      <video
        ref={playerRef} className={styles.video} controls playsInline muted={muted} preload="metadata" aria-label={label}
        onLoadedMetadata={({ currentTarget: video }) => {
          video.playbackRate = speed;
          video.currentTime = Math.min(start, video.duration);
          onDuration?.(video.duration);
          setError((stop ?? start) >= video.duration ? "The bookmark is outside this video. Adjust the time." : "");
        }}
        onSeeking={(e) => pauseAtDecision(e.currentTarget, stop)}
        onTimeUpdate={(e) => pauseAtDecision(e.currentTarget, stop)}
        onError={() => setError("Can’t play this clip. Check the file format or reload the video.")}
      >
        {videoId && captionId === videoId && (
          <track key={videoId} kind="captions" srcLang="en" label="English"
            src={`/api/videos/${encodeURIComponent(videoId)}/captions`} />
        )}
      </video>
      {error && <div className={styles.row} role="alert">
        <span className="composer-error">{error}</span>
        <button className="text-button" onClick={() => { setError(""); setReload((n) => n + 1); }}>Retry</button>
      </div>}
    </div>
  );
}

function BookmarkField({ label, playerRef, value, change }: {
  label: string; playerRef: PlayerRef; value: string; change: (value: string) => void;
}) {
  const seconds = parseMark(value);
  function seek() {
    const video = playerRef.current;
    if (video?.readyState && seconds !== null) {
      video.pause();
      video.currentTime = Math.min(seconds, video.duration);
    }
  }
  return (
    <div className={styles.stack}>
      <div className={styles.row}>
        <label className={styles.time}>
          {label}
          <input className="text-input" value={value} onChange={(e) => change(e.target.value)}
            onBlur={seek} onKeyDown={(e) => { if (e.key === "Enter") seek(); }} aria-invalid={seconds === null} />
        </label>
        <button className="text-button" aria-label={`Use current time for ${label}`} onClick={() => {
          const video = playerRef.current;
          if (video?.readyState) { video.pause(); change(formatMark(video.currentTime)); }
        }}><Bookmark size={13} /> Use current</button>
      </div>
      {seconds === null && <small>Enter minutes and seconds, such as 3:45.</small>}
    </div>
  );
}

function QuestionEditor({ films, videoId, time, quiz, onSave, pending }: Selection & {
  quiz?: Quiz; onSave: (quiz: Quiz) => void; pending: boolean;
}) {
  const playerRef = useRef<HTMLVideoElement>(null);
  const [id, setId] = useState(quiz?.videoId ?? videoId);
  const [start, setStart] = useState(formatMark(quiz?.startSeconds ?? Math.max(0, time - 15)));
  const [pause, setPause] = useState(formatMark(quiz?.pauseSeconds ?? (time || 15)));
  const [question, setQuestion] = useState(quiz?.question ?? "");
  const [answer, setAnswer] = useState(quiz?.answer ?? "");
  const film = films.find((item) => item.id === id);
  const startAt = parseMark(start);
  const pauseAt = parseMark(pause);
  const [duration, setDuration] = useState<number>();
  const parsed = quizSchema.safeParse({
    videoId: id, startSeconds: startAt, pauseSeconds: pauseAt, question, answer,
    step: 0, dueAt: null, starter: quiz?.starter ?? null,
  });
  const warning = pauseAt !== null && startAt !== null && pauseAt <= startAt
    ? "Pause after the clip starts."
    : pauseAt !== null && pauseAt >= (duration ?? film?.durationSeconds ?? Infinity)
      ? "Pause before the end of the video." : null;
  return (
    <section className={styles.panel}>
      <h3>{quiz ? "Edit decision" : "Create a decision quiz"}</h3>
      <p>Pick a moment just before a reaction. Pause the video and use its time, or type the timestamps.</p>
      <div className={styles.columns}>
        <div className={styles.stack}>
          <VideoPicker films={films} id={id} label="Search titles or folders" select={(next) => {
            setId(next); setStart("0:00"); setPause("0:15"); setDuration(undefined);
          }} />
          {film && <Clip key={id} playerRef={playerRef} videoId={id} start={startAt ?? 0}
            label="Preview quiz" onDuration={setDuration} />}
          <BookmarkField playerRef={playerRef} value={start} change={setStart} label="Start" />
          <BookmarkField playerRef={playerRef} value={pause} change={setPause} label="Pause" />
          {warning && <small role="alert">{warning}</small>}
        </div>
        <div className={styles.stack}>
          <label>Question
            <textarea className="text-area" value={question} onChange={(e) => setQuestion(e.target.value)}
              maxLength={350} placeholder="Their hand just posted. What would you do next?" />
          </label>
          <label>What to notice after the pause
            <textarea className="text-area" value={answer} onChange={(e) => setAnswer(e.target.value)}
              maxLength={1500} placeholder="Describe the reaction and why it works." />
          </label>
          <button className="button button--primary" disabled={pending || !parsed.success || !film || !!warning}
            onClick={() => { if (parsed.success) onSave(parsed.data); }}>
            <Check size={15} /> {pending ? "Saving…" : "Save quiz"}
          </button>
        </div>
      </div>
    </section>
  );
}

function Practice({ quiz, film, onGrade, pending }: {
  quiz: Quiz; film?: Film; onGrade: (recalled: boolean) => void; pending: boolean;
}) {
  const playerRef = useRef<HTMLVideoElement>(null);
  const [response, setResponse] = useState("");
  const [revealed, setRevealed] = useState(false);
  const days = nextIntervalDays(quiz);
  function playFrom(seconds: number) {
    const video = playerRef.current;
    if (video?.readyState) {
      video.currentTime = seconds;
      void video.play().catch(() => { /* Native play remains available. */ });
    }
  }
  return (
    <section className={styles.panel}>
      <div className={styles.columns}>
        <div className={styles.stack}>
          <Clip playerRef={playerRef} label="Quiz clip" videoId={quiz.videoId}
            start={revealed ? quiz.pauseSeconds : quiz.startSeconds} stop={revealed ? undefined : quiz.pauseSeconds} />
          <div className={styles.between}>
            <button className="text-button" onClick={() => playFrom(quiz.startSeconds)}>
              <RotateCcw size={14} /> Replay from {formatMark(quiz.startSeconds)}
            </button>
            <small>{revealed ? "Decision" : "Auto-pause"} at {formatMark(quiz.pauseSeconds)}</small>
          </div>
          {film && <Link className={styles.link} href={`/library/${encodeURIComponent(film.id)}?t=${quiz.startSeconds}`}>{film.name} ↗</Link>}
        </div>
        <div className={styles.stack}>
          <span className="eyebrow">Predict the next move</span>
          <h3>{quiz.question}</h3>
          {!revealed ? <>
            <textarea className="text-area" aria-label="Your answer" value={response}
              placeholder="Say it out loud or write your answer here…" onChange={(e) => setResponse(e.target.value)} />
            <button className="button button--primary" onClick={() => {
              setRevealed(true);
              playFrom(quiz.pauseSeconds);
            }}><Play size={14} /> Reveal and play</button>
          </> : <>
            {response && <small>Your answer · {response}</small>}
            <p className={styles.answer}>{quiz.answer}</p>
            <div className={styles.row}>
              <button className="button button--secondary" disabled={pending} onClick={() => onGrade(false)}>
                Again · 10 min
              </button>
              <button className="button button--primary" disabled={pending} onClick={() => onGrade(true)}>
                Got it · {days} day{days === 1 ? "" : "s"}
              </button>
            </div>
            <small>Choose when to see this decision again.</small>
          </>}
        </div>
      </div>
    </section>
  );
}

function DeleteButton({ label, disabled, remove }: { label: string; disabled: boolean; remove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return (
    <button className="icon-button icon-button--danger" aria-label={label} title={label}
      disabled={disabled} onClick={() => setConfirming(true)}><Trash2 size={14} /></button>
  );
  return (
    <div className={styles.row}>
      <button className={styles.danger} disabled={disabled} onClick={remove}>{label}?</button>
      <button className="text-button" onClick={() => setConfirming(false)}>Keep</button>
    </div>
  );
}

function useChange() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(operation: () => Promise<void>) {
    setPending(true);
    setError("");
    try { await operation(); }
    catch (e) { setError(message(e)); }
    finally { setPending(false); }
  }
  return { pending, run, error, clear: () => setError("") };
}

type Card = { id?: string; data: Quiz };

function QuizDeck(selection: Selection) {
  const { films, videoId } = selection;
  const { items, loading, error, save, remove } = useTrainingItems("quiz");
  const change = useChange();
  const [editor, setEditor] = useState(!!videoId);
  const [current, setCurrent] = useState<Card>();
  const [now, setNow] = useState(Date.now);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (loading) return <LoadingState label="Loading quizzes…" />;
  if (error) return <ErrorState message={error} />;
  // Due reviews precede brand-new material. Scheduled cards remain accessible.
  const due = (card: Card) => card.data.dueAt ? Date.parse(card.data.dueAt) : now;
  const cards: Card[] = [
    ...items,
    ...starterQuizzes(films, items.map((item) => item.data)).map((data) => ({ data })),
  ].sort((a, b) => due(a) - due(b));
  const ready = cards.filter((card) => due(card) <= now);
  const open = (card?: Card, edit = false) => {
    setEditor(edit); setCurrent(card); setNotice(""); change.clear();
  };
  function saveCard(quiz: Quiz, status: string) {
    void change.run(async () => {
      await save(quiz, current?.id);
      open(); setNotice(status);
    });
  }
  if (current || editor) return (
    <div className={styles.stack}>
      <div className={styles.between}>
        <button className="text-button" disabled={change.pending} onClick={() => open()}>
          <ArrowLeft size={14} /> All quizzes
        </button>
        {current && !editor && <button className="text-button" disabled={change.pending}
          onClick={() => open(current, true)}><Pencil size={14} /> Edit quiz</button>}
      </div>
      {editor ? (
        <QuestionEditor {...selection} quiz={current?.data} pending={change.pending}
          onSave={(quiz) => saveCard(quiz, "Saved and ready for review.")} />
      ) : current && (
        <Practice quiz={current.data} film={films.find((film) => film.id === current.data.videoId)}
          pending={change.pending} onGrade={(recalled) => {
            const updated = gradeQuiz(current.data, recalled, Date.now());
            saveCard(updated, recalled
              ? "Next review on " + new Date(updated.dueAt!).toLocaleDateString(undefined, { month: "short", day: "numeric" }) + "."
              : "You’ll see this decision again in 10 minutes.");
          }} />
      )}
      {change.error && <p className="composer-error" role="alert">{change.error}</p>}
    </div>
  );
  return (
    <section className={styles.stack}>
      <div className={styles.between}>
        <div className={styles.copy}>
          <h3>{ready.length ? `${ready.length} ready to review` : cards.length ? "You’re caught up" : "Your first quiz"}</h3>
          <p>Watch until the pause. Predict the reaction, then play the answer.</p>
        </div>
        <div className={styles.row}>
          <button className="button button--secondary" onClick={() => open(undefined, true)}><Plus size={14} /> New quiz</button>
          {!!ready.length && <button className="button button--primary" onClick={() => open(ready[0])}><Play size={14} /> Start review</button>}
        </div>
      </div>
      {notice && <small className={styles.notice} role="status">{notice}</small>}
      {change.error && <p className="composer-error" role="alert">{change.error}</p>}
      {!!cards.length && <div className={styles.list}>
        {cards.map((card) => {
          const { data, id } = card;
          const film = films.find((item) => item.id === data.videoId);
          return (
            <div className={styles.item} key={id ?? data.starter}>
              <button onClick={() => open(card)} className={styles.open}>
                <span className={styles.timestamp}>{formatMark(data.pauseSeconds)}</span>
                <span className={styles.copy}>
                  <strong>{data.question}</strong>
                  <small>{film?.name ?? "Video missing from Drive"} · {id ? "Saved quiz" : "Starter quiz"}</small>
                </span>
                <span className={due(card) <= now ? "badge badge--focus" : "badge"}>
                  {due(card) <= now ? "Ready" : new Date(due(card)).toLocaleString(undefined, {
                    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
                  })}
                </span>
              </button>
              {id && <DeleteButton disabled={change.pending} label={data.starter ? "Reset starter" : "Delete quiz"}
                remove={() => void change.run(() => remove(id))} />}
            </div>
          );
        })}
      </div>}
    </section>
  );
}

function CompareEditor({ films, videoId, time, saved, onSave, pending }: Selection & {
  saved?: Comparison; onSave: (data: Comparison) => void; pending: boolean;
}) {
  const instruction = useRef<HTMLVideoElement>(null);
  const roll = useRef<HTMLVideoElement>(null);
  const [instructionId, setInstructionId] = useState(saved?.instructionId ?? videoId);
  const [instructionMark, setInstructionMark] = useState(formatMark(saved?.instructionAt ?? time));
  const [local, setLocal] = useState(!saved?.rollId);
  const [driveRoll, setDriveRoll] = useState(saved?.rollId ?? "");
  const rollId = local ? null : driveRoll;
  const [rollMark, setRollMark] = useState(formatMark(saved?.rollAt ?? 0));
  const [file, setFile] = useState<File>();
  const [name, setName] = useState(saved?.name ?? "");
  const [feedback, setFeedback] = useState(saved?.feedback ?? "");
  const [speed, setSpeed] = useState(0.5);
  const [warning, setWarning] = useState("");
  const instructionAt = parseMark(instructionMark);
  const rollAt = parseMark(rollMark);
  const instructional = films.find((film) => film.id === instructionId);
  const recording = films.find((film) => film.id === rollId);
  const hasRoll = rollId === null ? !!file : !!recording;
  const parsed = comparisonSchema.safeParse({ instructionId, instructionAt, rollId, rollAt, name, feedback });
  const canSave = !!instructional && (hasRoll || (saved?.rollId === null && rollId === null)) && parsed.success;
  const unchanged = saved && parsed.success && Object.keys(parsed.data).every((key) =>
    parsed.data[key as keyof Comparison] === saved[key as keyof Comparison]);
  function validTimes() {
    const left = roll.current?.duration || recording?.durationSeconds;
    const right = instruction.current?.duration || instructional?.durationSeconds;
    if (rollAt === null || instructionAt === null ||
        (left && rollAt >= left) || (right && instructionAt >= right)) {
      setWarning("Check that both bookmarks are inside the videos.");
      return false;
    }
    setWarning("");
    return true;
  }
  function playTogether() {
    const left = roll.current;
    const right = instruction.current;
    if (!left?.readyState || !right?.readyState) {
      setWarning("Wait for both videos to load before playing them together.");
      return;
    }
    if (!validTimes() || rollAt === null || instructionAt === null) return;
    left.currentTime = rollAt;
    right.currentTime = instructionAt;
    void Promise.all([left.play(), right.play()]).catch(() => {
      left.pause(); right.pause();
      setWarning("This device couldn’t start both clips together. Use each video’s play button.");
    });
  }
  return (
    <section className={styles.panel}>
      <div className={styles.columns}>
        <div className={styles.pair}>
          <div className={styles.between}>
            <h3>Your round</h3>
            <div className="filter-pills">
              <button className={local ? "is-active" : ""} aria-pressed={local}
                onClick={() => setLocal(true)}>Local file</button>
              <button className={!local ? "is-active" : ""} aria-pressed={!local}
                onClick={() => setLocal(false)}>Drive</button>
            </div>
          </div>
          <div hidden={!local}>
            <input type="file" accept="video/*" aria-label="Choose your recording" className={styles.file}
              onChange={(e) => setFile(e.target.files?.[0])} />
            <small>This recording stays on your device. Choose the same file when you revisit the bookmark.</small>
          </div>
          {!local && <VideoPicker films={films} id={driveRoll} label="Find your roll in Drive" select={(id) => {
            setDriveRoll(id); setRollMark("0:00");
          }} />}
          {hasRoll ? <Clip playerRef={roll} label="Your round" videoId={recording?.id} file={local ? file : undefined}
            start={rollAt ?? 0} speed={speed} muted /> : <div className={styles.placeholder}>Choose a round</div>}
          <BookmarkField playerRef={roll} value={rollMark} change={setRollMark} label="Round" />
        </div>
        <div className={styles.pair}>
          <h3>Instructional</h3>
          <VideoPicker films={films} id={instructionId} label="Find a demonstration" select={(id) => {
            setInstructionId(id); setInstructionMark("0:00");
          }} />
          {instructional ? <Clip playerRef={instruction} label="Instructional" videoId={instructionId}
            start={instructionAt ?? 0} speed={speed} /> : <div className={styles.placeholder}>Choose a demonstration</div>}
          <BookmarkField playerRef={instruction} value={instructionMark} change={setInstructionMark} label="Demo" />
        </div>
      </div>
      <div className={styles.between}>
        <div className={styles.row}>
          <button className="button button--primary" disabled={!hasRoll || !instructional} onClick={playTogether}>
            <Play size={14} /> Play from bookmarks
          </button>
          <button className="button button--secondary" onClick={() => { roll.current?.pause(); instruction.current?.pause(); }}>
            <Pause size={14} /> Pause both
          </button>
        </div>
        <div className="filter-pills" role="group" aria-label="Playback speed for both videos">
          {[0.25, 0.5, 0.75, 1].map((rate) => (
            <button key={rate} className={speed === rate ? "is-active" : ""} aria-pressed={speed === rate}
              onClick={() => setSpeed(rate)}>{rate}×</button>
          ))}
        </div>
      </div>
      {warning && <p className="composer-error" role="alert">{warning}</p>}
      <label>Moment
        <input className="text-input" value={name} onChange={(e) => setName(e.target.value)}
          maxLength={120} placeholder="e.g. Lost the underhook in half guard" />
      </label>
      <label>Feedback
        <textarea className="text-area" value={feedback} onChange={(e) => setFeedback(e.target.value)}
          maxLength={4000} placeholder="What changed in your round? Add your coach’s correction or one detail to test." />
      </label>
      <div className={styles.row}>
        <button className="button button--primary" disabled={pending || unchanged || !canSave}
          onClick={() => { if (parsed.success && validTimes()) onSave(parsed.data); }}>
          {unchanged ? <Check size={14} /> : <Bookmark size={14} />}
          {pending ? "Saving…" : unchanged ? "Saved" : "Save comparison"}
        </button>
        <small role="status">{unchanged ? "Bookmarks and feedback saved." : "Saves both timestamps and your feedback."}</small>
      </div>
    </section>
  );
}

function Comparisons(selection: Selection) {
  const { items, loading, error, save, remove } = useTrainingItems("comparison");
  const [active, setActive] = useState<Saved<Comparison> | "new" | null>(selection.videoId ? "new" : null);
  const change = useChange();
  if (loading) return <LoadingState label="Loading comparisons…" />;
  if (error) return <ErrorState message={error} />;
  if (active) {
    const saved = active === "new" ? undefined : active;
    return (
      <div className={styles.stack}>
        <div className={styles.row}>
          <button className="text-button" disabled={change.pending} onClick={() => { setActive(null); change.clear(); }}>
            <ArrowLeft size={14} /> All comparisons
          </button>
        </div>
        <CompareEditor {...selection} pending={change.pending} saved={saved?.data}
          onSave={(data) => void change.run(async () => {
            // Keep both players mounted, including any device-only recording.
            const id = await save(data, saved?.id);
            setActive({ id, data });
          })} />
        {change.error && <p role="alert" className="composer-error">{change.error}</p>}
      </div>
    );
  }
  return (
    <section className={styles.stack}>
      <div className={styles.between}>
        <div className={styles.copy}>
          <h3>Compare your rolls</h3>
          <p>Line up two moments, slow them down and save a correction for next time.</p>
        </div>
        <button className="button button--primary" onClick={() => { change.clear(); setActive("new"); }}>
          <Plus size={14} /> New comparison
        </button>
      </div>
      {change.error && <p role="alert" className="composer-error">{change.error}</p>}
      {!!items.length && <div className={styles.list}>
        {items.map((item) => (
          <div className={styles.item} key={item.id}>
            <button className={styles.open} onClick={() => { change.clear(); setActive(item); }}>
              <span className={styles.timestamp}>{formatMark(item.data.rollAt)}</span>
              <span className={styles.copy}>
                <strong>{item.data.name}</strong>
                <small>{item.data.rollId ? "Drive" : "Local file"} · {item.data.feedback || "No feedback yet"}</small>
              </span>
              <ChevronRight size={16} />
            </button>
            <DeleteButton disabled={change.pending} label="Delete comparison" remove={() => void change.run(() => remove(item.id))} />
          </div>
        ))}
      </div>}
    </section>
  );
}

function Review({ compare, ...selection }: Selection & { compare: boolean }) {
  const [sideBySide, setSideBySide] = useState(compare);
  return (
    <div className={styles.room}>
      <div className={styles.row}>
        <div className="filter-pills">
          <button className={!sideBySide ? "is-active" : ""} aria-pressed={!sideBySide} onClick={() => setSideBySide(false)}>
            <FilmIcon size={14} /> Decision quizzes
          </button>
          <button className={sideBySide ? "is-active" : ""} aria-pressed={sideBySide} onClick={() => setSideBySide(true)}>
            <SplitSquareHorizontal size={14} /> Side by side
          </button>
        </div>
      </div>
      {sideBySide ? <Comparisons {...selection} /> : <QuizDeck {...selection} />}
    </div>
  );
}

export function FilmRoom() {
  const params = useSearchParams();
  const [films, setFilms] = useState<Film[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    api.library().then(({ root }) => {
      if (!cancelled) setFilms(filmsFromLibrary(root));
    }).catch((e) => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; };
  }, []);
  if (error) return <ErrorState message={error} />;
  if (!films) return <LoadingState label="Loading videos…" />;
  if (!films.length) return (
    <div className="mini-empty">
      <strong>No videos synced</strong>
      <Link className={styles.link} href="/library">Open Library and sync Drive</Link>
    </div>
  );
  return (
    <Review key={params.toString()} films={films} compare={params.get("compare") === "1"}
      videoId={params.get("video") ?? ""} time={parseMark(params.get("t") ?? "") ?? 0} />
  );
}
