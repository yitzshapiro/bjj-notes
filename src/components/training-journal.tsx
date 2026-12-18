"use client";

import Link from "next/link";
import { Mic, Plus, Sparkles, Square, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type GameEntry, type HitContext, request } from "@/lib/client-api";
import { HIT_CONTEXT_LABEL, HIT_CONTEXTS } from "@/lib/game-status";
import { formatDate } from "@/lib/format";
import {
  matchGame,
  outcomeNames,
  suggestResults,
  topicKey,
  type Observation,
  type TrainingSession,
} from "@/lib/training";
import type { TrainingItem } from "@/lib/training-client";
import { providerName } from "./coach-settings";
import s from "./training.module.css";

type Recognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: (event: { resultIndex: number; results: ArrayLike<{ 0: { transcript: string } }> }) => void;
  onend: () => void;
  onerror: () => void;
};
function Dictate({ append }: { append: (words: string) => void }) {
  const active = useRef<Recognizer | null>(null);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  useEffect(
    () => () => {
      const rec = active.current;
      active.current = null;
      rec?.abort();
    },
    [],
  );
  function toggle() {
    if (active.current) {
      active.current.stop();
      return;
    }
    setError("");
    const browser = window as Window & {
      SpeechRecognition?: new () => Recognizer;
      webkitSpeechRecognition?: new () => Recognizer;
    };
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Speech) {
      setError("Use your keyboard’s microphone to dictate on this device.");
      return;
    }
    const rec = new Speech();
    rec.lang = "en-US";
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (e) => {
      if (active.current !== rec) return;
      for (let i = e.resultIndex; i < e.results.length; i++) append(e.results[i][0].transcript);
    };
    rec.onend = () => {
      if (active.current === rec) {
        active.current = null;
        setListening(false);
      }
    };
    rec.onerror = () => {
      if (active.current === rec) {
        setError("Couldn’t hear you. Check microphone permission or use keyboard dictation.");
        rec.onend();
      }
    };
    active.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      rec.onerror();
    }
  }
  return (
    <div className={s.actions}>
      <button type="button" className="button button--secondary" aria-pressed={listening} onClick={toggle}>
        {listening ? <Square size={14} /> : <Mic size={14} />}
        {listening ? "Stop listening" : "Dictate"}
      </button>
      <small>{error || "Dictation uses your browser’s speech service."}</small>
    </div>
  );
}

function day(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function LogSession({
  initial,
  game,
  provider,
  save,
  disabled = false,
}: {
  initial: Observation[];
  game: GameEntry[];
  provider: string;
  save: (data: TrainingSession, id: string) => Promise<void>;
  disabled?: boolean;
}) {
  const [notes, setNotes] = useState("");
  const [context, setContext] = useState<HitContext>("live");
  const [date, setDate] = useState(() => day(new Date()));
  const [results, setResults] = useState(initial);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const draft = useRef<{ id: string; at: string; date: string } | null>(null);
  const suggested = suggestResults(notes).filter(
    (o) => !results.some((x) => topicKey(x.topic) === topicKey(o.topic)),
  );
  const link = (item: Observation) => ({ ...item, entryId: matchGame(item.topic, game) });
  function update(index: number, patch: Partial<Observation>) {
    setResults((current) => current.map((o, i) => (i === index ? { ...o, ...patch } : o)));
  }
  async function analyze() {
    setBusy("analysis");
    setError("");
    setNotice("");
    try {
      const response = await request<{ observations: Omit<Observation, "entryId">[] }>("/api/coach", {
        method: "POST",
        body: JSON.stringify({ action: "journal", provider, notes }),
      });
      const additions = response.observations
        .filter((o) => !results.some((r) => topicKey(o.topic) === topicKey(r.topic)))
        .map((o) => link({ ...o, entryId: null }));
      setResults([...results, ...additions].slice(0, 12));
      setNotice(
        additions.length
          ? "Check the suggested results and My Game links before saving."
          : "No new results detected. You can add one below.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function commit() {
    setBusy("saving");
    setError("");
    try {
      if (!draft.current || draft.current.date !== date) {
        const at = date === day(new Date()) ? new Date() : new Date(date + "T12:00:00");
        draft.current = { id: crypto.randomUUID(), at: at.toISOString(), date };
      }
      await save({ trainedAt: draft.current.at, context, observations: results, notes }, draft.current.id);
      setResults([]);
      setNotes("");
      setNotice("Session saved.");
      draft.current = null;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  return (
    <section className={s.panel} id="log">
      <div className={s.between}>
        <h2>Log a session</h2>
        <div className={s.actions}>
          <input
            aria-label="Training date"
            type="date"
            max={day(new Date())}
            value={date}
            className="text-input"
            onChange={(e) => setDate(e.target.value)}
          />
          <select
            aria-label="Session type"
            value={context}
            className="select-input"
            onChange={(e) => setContext(e.target.value as HitContext)}
          >
            {HIT_CONTEXTS.map((k) => (
              <option value={k} key={k}>
                {HIT_CONTEXT_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <textarea
        disabled={!!busy}
        className="text-area"
        maxLength={6000}
        aria-label="Training notes"
        placeholder="Got swept twice from half guard. Hit a triangle. Coach reminded me to win the grip first…"
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          setNotice("");
        }}
      />
      <Dictate
        key={notice === "Session saved." ? "reset" : "draft"}
        append={(words) => setNotes((n) => (n + " " + words).trim().slice(0, 6000))}
      />
      {notes.trim() && (
        <div className={s.actions}>
          {provider !== "library" && (
            <button className="button button--secondary" disabled={!!busy} onClick={() => void analyze()}>
              <Sparkles size={14} />
              {busy === "analysis" ? "Analyzing…" : "Analyze with " + providerName(provider)}
            </button>
          )}
          {suggested.map((o) => (
            <button
              key={o.topic + o.outcome}
              className="button button--secondary"
              disabled={!!busy || results.length >= 12}
              onClick={() => setResults([...results, link(o)])}
            >
              <Plus size={13} />
              {o.topic} · {outcomeNames[o.outcome]}
            </button>
          ))}
          {provider !== "library" && <small>Analysis sends this note to OpenAI.</small>}
        </div>
      )}
      <div className={s.between}>
        <strong>Results</strong>
        <button
          className="text-button"
          disabled={!!busy || results.length >= 12}
          onClick={() => setResults([...results, { topic: "", outcome: "missed", entryId: null }])}
        >
          <Plus size={14} />
          Add result
        </button>
      </div>
      {results.map((o, i) => (
        <div key={i} className={s.result}>
          <input
            disabled={!!busy}
            className="text-input"
            maxLength={160}
            aria-label="Position or technique"
            placeholder="Position or technique"
            value={o.topic}
            onChange={(e) => update(i, { topic: e.target.value, entryId: null })}
          />
          <select
            disabled={!!busy}
            className="select-input"
            aria-label="Outcome"
            value={o.outcome}
            onChange={(e) => update(i, { outcome: e.target.value as Observation["outcome"] })}
          >
            {Object.entries(outcomeNames).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select
            disabled={!!busy}
            aria-label="Link to My Game"
            className="select-input"
            value={o.entryId ?? ""}
            onChange={(e) => {
              const entry = game.find((g) => g.id === e.target.value);
              update(i, { entryId: entry?.id ?? null, topic: o.topic || entry?.label.slice(0, 160) || "" });
            }}
          >
            <option value="">Journal only</option>
            {game.map((g) => (
              <option value={g.id} key={g.id}>
                My Game · {g.label}
              </option>
            ))}
          </select>
          <button
            disabled={!!busy}
            className="icon-button"
            aria-label="Remove result"
            onClick={() => setResults(results.filter((_, j) => i !== j))}
          >
            <X size={15} />
          </button>
        </div>
      ))}
      {results.some((o) => o.outcome === "hit" && o.entryId) && (
        <small>
          Each linked success also adds one {HIT_CONTEXT_LABEL[context].toLowerCase()} hit to My Game.
        </small>
      )}
      {error && (
        <p role="alert" className="composer-error">
          {error}
        </p>
      )}
      {notice && <small role="status">{notice}</small>}
      <div>
        <button
          type="button"
          className="button button--primary"
          disabled={
            !!busy ||
            disabled ||
            !date ||
            date > day(new Date()) ||
            (!notes.trim() && !results.length) ||
            results.some((x) => !x.topic.trim())
          }
          onClick={() => void commit()}
        >
          {busy === "saving" ? "Saving…" : "Save session"}
        </button>
      </div>
    </section>
  );
}

export function JournalHistory({
  items,
  remove,
}: {
  items: TrainingItem<TrainingSession>[];
  remove: (id: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const filtered = items.filter(({ data }) =>
    (data.notes + " " + data.observations.map((x) => x.topic).join(" "))
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  if (!items.length) return null;
  return (
    <section className={s.list}>
      <h2>Past sessions</h2>
      <input
        type="search"
        aria-label="Search past sessions"
        className="text-input"
        placeholder="Find a position or a note"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {error && <p role="alert">{error}</p>}
      {!filtered.length && <small>No matching sessions.</small>}
      {filtered.map(({ id, data }) => (
        <article className={s.source} key={id}>
          <div className={s.between}>
            <strong>
              {formatDate(data.trainedAt)} · {HIT_CONTEXT_LABEL[data.context]}
            </strong>
            {confirm === id ? (
              <div className={s.actions}>
                <button className="text-button" onClick={() => setConfirm("")}>
                  Cancel
                </button>
                <button
                  className="text-button"
                  onClick={() => void remove(id).catch((e) => setError(e.message))}
                >
                  Delete session and linked hits
                </button>
              </div>
            ) : (
              <button className="icon-button" aria-label="Delete session" onClick={() => setConfirm(id)}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
          {data.notes && <p className={s.notes}>{data.notes}</p>}
          <div className={s.actions}>
            {data.observations.map((o, i) => (
              <Link
                key={i}
                className={"badge" + (o.outcome === "hit" ? " badge--focus" : "")}
                href={"/train?ask=" + encodeURIComponent(o.topic)}
              >
                {o.topic} · {outcomeNames[o.outcome]} ↗
              </Link>
            ))}
          </div>
        </article>
      ))}
    </section>
  );
}
