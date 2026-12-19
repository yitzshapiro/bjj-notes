"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  LoaderCircle,
  ListChecks,
  MessageCircle,
  Mic,
  NotebookPen,
  Search,
  SlidersHorizontal,
  Square,
  SquarePen,
  Target,
  X,
} from "lucide-react";
import type { ProviderStatus } from "@/lib/coach-auth";
import { followUp, objective, recentResults, type Exchange } from "@/lib/coach-chat";
import { requestCoach } from "@/lib/coach-stream-client";
import { targetId } from "@/lib/training";
import { useTrainingItems } from "@/lib/training-client";
import { AppHeader } from "./app-header";
import { CoachHistory } from "./coach-history";
import { useCoachChats } from "./use-coach-chats";
import { CoachSettings, useCoachProvider } from "./coach-settings";
import { CoachAnswer } from "./coach-answer";
import { useDictation } from "./use-dictation";
import s from "./coach.module.css";

const starters = [
  { icon: Target, title: "Fix a problem", question: "How do I stop a knee cut before they flatten me out?" },
  {
    icon: MessageCircle,
    title: "Explore a reaction",
    question: "What if they pull their elbow out of my shoulder crunch?",
  },
  {
    icon: ListChecks,
    title: "Plan a drill",
    question: "Give me a partner drill to practice escaping mount in no-gi.",
  },
];
const searches = [
  { icon: Target, title: "Guard retention", question: "Stopping a knee cut from open guard" },
  { icon: MessageCircle, title: "Sweeps", question: "Shoulder crunch butterfly sweep" },
  { icon: ListChecks, title: "Escapes", question: "Elbow escape from mount" },
];

export function CoachPanel({ status, mode }: { status: ProviderStatus; mode?: string }) {
  const params = useSearchParams();
  const [initial] = useState(() => params.get("ask")?.trim().slice(0, 800) ?? "");
  const [initialChat] = useState(() => (initial ? null : params.get("chat") || undefined));
  const { provider, choose } = useCoachProvider(status, mode);
  const ai = provider !== "library";
  const [text, setText] = useState(initial);
  const [notes, setNotes] = useState(false);
  const [results, setResults] = useState(false);
  const [draft, setDraft] = useState<Exchange>();
  const history = useCoachChats(initialChat, Boolean(draft));
  const { current, pending, opening } = history;
  const [error, setError] = useState("");
  const [player, setPlayer] = useState<{ turn: string; source: number }>();
  const [saved, setSaved] = useState<string>();
  const [away, setAway] = useState(false);
  const dictation = useDictation(text, setText, 800);
  const journal = useTrainingItems("session");
  const goal = useTrainingItems("target");
  const recent = useMemo(() => recentResults(journal.items.map((i) => i.data)), [journal.items]);
  const inflight = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const options = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const turns = current?.turns ?? [];
  const empty = !turns.length && !draft;
  const displayed = draft ? [...turns, draft] : turns;
  const includeResults = ai && results && !!recent;
  const previous = turns.at(-1);
  const missingContext = [
    previous?.notes && !notes ? "Video notes" : "",
    previous?.results && !includeResults ? "Recent results" : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const extras = [notes ? "Notes" : "", includeResults ? "Results" : ""].filter(Boolean).join(" + ");

  useEffect(() => {
    if (initial) window.history.replaceState(null, "", "/coach");
    return () => {
      inflight.current?.abort();
    };
  }, [initial]);
  useLayoutEffect(() => {
    const field = editor.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = field.scrollHeight + "px";
  }, [text, empty]);
  useEffect(() => {
    const view = window.visualViewport;
    const element = viewport.current;
    if (!view || !element) return;
    // iOS often reduces the visual viewport only when the keyboard opens.
    const resize = () => {
      if (view.scale !== 1) return;
      element.style.setProperty("--available", view.height + "px");
      element.style.setProperty("--offset", view.offsetTop + "px");
      element.toggleAttribute("data-compact", view.height < 490);
      element.toggleAttribute("data-keyboard", view.height < window.innerHeight * 0.8);
      if (empty && editor.current === document.activeElement && view.height < 550) {
        editor.current?.closest("[data-composer]")?.scrollIntoView({ block: "center", behavior: "instant" });
      }
      if (follow.current && scroll.current && !empty) scroll.current.scrollTop = scroll.current.scrollHeight;
    };
    resize();
    view.addEventListener("resize", resize);
    view.addEventListener("scroll", resize);
    return () => {
      view.removeEventListener("resize", resize);
      view.removeEventListener("scroll", resize);
    };
  }, [empty]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    if (empty) el.scrollTop = 0;
    else if (follow.current) el.scrollTop = el.scrollHeight;
  }, [draft, current, empty]);

  const jump = useCallback(() => {
    follow.current = true;
    setAway(false);
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, []);
  function abort() {
    inflight.current?.abort();
    inflight.current = null;
    setDraft(undefined);
  }
  function selectChat(id: string | null, keepText = false) {
    abort();
    dictation.cancel();
    setError("");
    setPlayer(undefined);
    if (!keepText) setText("");
    setNotes(false);
    setResults(false);
    history.open(id);
    jump();
  }
  const cancelDictation = dictation.cancel;
  const edit = useCallback(
    (value: string) => {
      cancelDictation();
      setText(value);
      setError("");
      editor.current?.focus();
      if (!empty) jump();
    },
    [cancelDictation, empty, jump],
  );
  const selectSource = useCallback((turn: string, source: number | null) => {
    follow.current = false;
    setPlayer(source ? { turn, source } : undefined);
  }, []);
  const saveGoal = goal.save;
  const pin = useCallback(
    async (turn: Exchange, source?: number) => {
      await saveGoal(objective(turn, source), targetId);
      setSaved(turn.id);
    },
    [saveGoal],
  );
  async function send() {
    const question = text.trim();
    if (question.length < 2 || inflight.current || history.busy || opening) return;
    history.stopRefresh();
    dictation.cancel();
    if (window.matchMedia("(pointer: coarse)").matches) editor.current?.blur();
    setError("");
    setText("");
    setPlayer(undefined);
    jump();
    const controller = new AbortController();
    inflight.current = controller;
    const settings = { provider, notes, results: includeResults };
    const turn: Exchange = { id: crypto.randomUUID(), question, ...settings, response: { sources: [] } };
    setDraft(turn);
    try {
      const response = await requestCoach(
        {
          provider,
          question,
          includeNotes: notes,
          context: includeResults ? recent : "",
          history: followUp(turns, settings),
        },
        controller.signal,
        (response) => {
          if (!controller.signal.aborted) setDraft({ ...turn, response });
        },
      );
      if (controller.signal.aborted) return;
      void history.append({ ...turn, response });
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(
          e instanceof Error && !(e instanceof TypeError)
            ? e.message
            : "Couldn’t reach Coach. Check your connection and try again.",
        );
        setText((value) => value || question);
      }
    } finally {
      if (inflight.current === controller) {
        inflight.current = null;
        setDraft(undefined);
      }
    }
  }
  function stop() {
    abort();
    if (draft) setText((value) => value || draft.question);
  }
  const composer = (
    <div className={s.inputArea}>
      {pending?.error ? (
        <div className={s.sync} role="alert">
          <span>Answer unsaved. {pending.error}</span>
          <button type="button" onClick={() => void history.retry()}>
            {pending.conflict ? "Save this answer in a new chat" : "Retry save"}
          </button>
          <button type="button" onClick={history.discard}>
            Discard unsaved answer
          </button>
        </div>
      ) : history.syncError ? (
        <div className={s.sync} role="alert">
          <span>{history.syncError}</span>
          <button type="button" onClick={() => void history.refresh()}>
            Try again
          </button>
        </div>
      ) : null}
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {dictation.error && (
        <p role="alert" className={s.error}>
          {dictation.error}
        </p>
      )}
      <div className={s.composer} data-composer="" data-listening={dictation.listening || undefined}>
        <textarea
          aria-label={ai ? "Message Coach" : "Search your library"}
          ref={editor}
          rows={1}
          value={text}
          maxLength={800}
          placeholder={
            dictation.listening
              ? "Listening…"
              : !ai
                ? "Search by position, technique or grip…"
                : empty
                  ? "Describe what happened in your last round…"
                  : "Ask a follow-up…"
          }
          onChange={(e) => {
            dictation.cancel();
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              !window.matchMedia("(pointer: coarse)").matches
            ) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className={s.tools}>
          <button
            type="button"
            className={s.options}
            title="Choose what Coach uses"
            aria-haspopup="dialog"
            onClick={() => options.current?.showModal()}
          >
            <SlidersHorizontal size={16} />
            <span>{extras || "Context"}</span>
            <ChevronDown size={14} />
          </button>
          {text.length > 699 && <span className={s.counter}>{800 - text.length} left</span>}
          <button
            type="button"
            aria-label={dictation.listening ? "Stop listening" : "Dictate a question"}
            aria-pressed={dictation.listening}
            title={dictation.listening ? "Stop listening" : "Dictate with your browser’s speech service"}
            onClick={dictation.toggle}
            className={s.mic}
          >
            {dictation.listening ? (
              <>
                <span className={s.pulse} />
                <span>Listening</span>
                <Square fill="currentColor" size={13} />
              </>
            ) : (
              <Mic size={19} />
            )}
          </button>
          {draft ? (
            <button
              type="button"
              aria-label="Stop response"
              title="Stop response"
              className={s.send}
              onClick={stop}
            >
              <Square size={15} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className={s.send}
              disabled={text.trim().length < 2 || history.busy}
              title={ai ? "Send message" : "Find clips"}
              aria-label={ai ? "Send message" : "Find clips"}
              onClick={() => void send()}
            >
              {ai ? <ArrowUp size={21} strokeWidth={2.5} /> : <Search size={19} />}
            </button>
          )}
        </div>
      </div>
      {dictation.listening && (
        <small role="status">Listening with your browser’s speech service. Tap the square to finish.</small>
      )}
    </div>
  );

  return (
    <div className={s.page} ref={viewport}>
      <AppHeader />
      <main className={s.workspace}>
        <div className={s.toolbar}>
          <CoachSettings
            provider={provider}
            choose={(id) => {
              if (draft) stop();
              choose(id);
            }}
            status={status}
          />
          <div className={s.tools}>
            <CoachHistory
              chats={history.chats}
              activeId={current?.id ?? null}
              loading={history.loading}
              error={history.error}
              onOpen={history.refresh}
              onSelect={selectChat}
              onDelete={async (chat) => {
                await history.remove(chat);
                if (chat.id === current?.id || chat.id === opening?.id) selectChat(null);
              }}
              disabled={history.busy}
            />
            <button
              type="button"
              className={s.tool}
              onClick={() => selectChat(null)}
              disabled={!!pending || (empty && !opening && !text && !error && !dictation.listening)}
            >
              <SquarePen size={16} /> New chat
            </button>
          </div>
        </div>
        <div
          ref={scroll}
          data-chat-scroll=""
          className={s.scroll}
          onScroll={(e) => {
            if (empty) return;
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 65;
            setAway(!follow.current);
          }}
        >
          {opening ? (
            <div className={s.landing}>
              <div className={s.opening}>
                {opening.error ? (
                  <>
                    <p role="alert">{opening.error}</p>
                    {!opening.missing && (
                      <button
                        type="button"
                        className="button button--secondary"
                        onClick={() => history.open(opening.id)}
                      >
                        Try again
                      </button>
                    )}
                    <button
                      type="button"
                      className="button button--primary"
                      onClick={() => selectChat(null, true)}
                    >
                      {text ? "Keep draft in a new chat" : "Start a new chat"}
                    </button>
                  </>
                ) : (
                  <span role="status">
                    <LoaderCircle className="spin" size={18} /> Opening chats…
                  </span>
                )}
              </div>
            </div>
          ) : empty ? (
            <div className={s.landing}>
              <div className={s.welcome}>
                <span className={s.emblem} aria-hidden="true" />
                <h1>{ai ? "What happened on the mat?" : "Find a moment in your library"}</h1>
                <p>
                  {ai
                    ? "Describe the position and your partner’s reaction. I’ll find the clips, explain what to change and suggest a drill."
                    : "Search your videos by what was said or taught. Open Coach settings to connect ChatGPT for answers and drills."}
                </p>
                {composer}
                <div className={s.starters}>
                  {(ai ? starters : searches).map(({ title, question, icon: Icon }, i) => {
                    const target = goal.items[0]?.data.topic;
                    const custom = i === 2 && target;
                    const example = custom
                      ? ai
                        ? `What should I work on for ${target} in my next class?`
                        : target
                      : question;
                    return (
                      <button key={title} type="button" onClick={() => edit(example)}>
                        <span>
                          <Icon size={16} />
                          {custom ? "Your class goal" : title}
                          <ArrowUpRight size={15} />
                        </span>
                        {example}
                      </button>
                    );
                  })}
                </div>
                <small className={s.hint}>
                  {ai
                    ? "Choose an example to edit it. In an answer, tap a timestamp to watch the clip."
                    : "Choose an example to edit it, then tap search."}
                </small>
              </div>
            </div>
          ) : (
            <div className={s.thread}>
              <h1 className="sr-only">Coach conversation</h1>
              {displayed.map((turn) => (
                <CoachAnswer
                  key={turn.id}
                  turn={turn}
                  pending={turn === draft}
                  busy={Boolean(draft)}
                  active={player?.turn === turn.id ? player.source : null}
                  select={selectSource}
                  saved={saved === turn.id}
                  hasGoal={Boolean(goal.items.length)}
                  save={pin}
                  retry={edit}
                />
              ))}
              {ai && !draft && turns.at(-1)?.response.lesson && (
                <div className={s.followUps} aria-label="Suggested follow-ups">
                  <button type="button" onClick={() => edit("Can you break down the setup step by step?")}>
                    Break down the setup <ArrowUpRight size={14} />
                  </button>
                  <button type="button" onClick={() => edit("What should I do if my partner counters by ")}>
                    What if they counter? <ArrowUpRight size={14} />
                  </button>
                </div>
              )}
              {!draft && !pending?.error && (
                <div className={s.savedStatus} role="status">
                  {pending ? (
                    <>
                      <LoaderCircle className="spin" size={14} /> Saving…
                    </>
                  ) : (
                    <>
                      <Check size={14} /> Saved to Chats
                    </>
                  )}
                </div>
              )}
              {!draft &&
                !pending &&
                previous &&
                (previous.provider !== provider ? (
                  <small className={s.hint}>
                    You switched providers. Earlier messages won’t be sent to this one.
                  </small>
                ) : missingContext ? (
                  <small className={s.hint}>
                    To include the last exchange in your follow-up, enable {missingContext} in Context.
                  </small>
                ) : null)}
            </div>
          )}
        </div>
        {!empty && (
          <div className={s.footer}>
            {away && (
              <button className={s.jump} type="button" aria-label="Jump to latest message" onClick={jump}>
                <ArrowDown size={17} />
              </button>
            )}
            {composer}
          </div>
        )}
      </main>
      <dialog ref={options} className={s.dialog} aria-labelledby="source-title">
        <header>
          <h2 id="source-title">What to include</h2>
          <button className="icon-button" aria-label="Close sources" onClick={() => options.current?.close()}>
            <X size={18} />
          </button>
        </header>
        <div className={s.choice}>
          <BookOpen size={19} />
          <div>
            <strong>Video library</strong>
            <p>Coach searches transcripts and saved divisions. Videos stay in Drive.</p>
          </div>
          <Check size={18} />
        </div>
        <label className={s.choice}>
          <NotebookPen size={19} />
          <div>
            <strong>Video notes</strong>
            <p>Include your own notes that match this question.</p>
          </div>
          <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
        </label>
        {ai && (
          <label className={s.choice}>
            <ListChecks size={19} />
            <div>
              <strong>Recent results</strong>
              <p>
                {recent
                  ? "Send techniques and outcomes from your last four sessions. Journal text stays private."
                  : "Log an outcome in the training journal to use it here."}
              </p>
            </div>
            <input
              type="checkbox"
              disabled={!recent}
              checked={includeResults}
              onChange={(e) => setResults(e.target.checked)}
            />
          </label>
        )}
        <p>
          {ai
            ? "OpenAI receives your question, matching excerpts, selected context and up to three previous exchanges. Start a new chat to change topics."
            : "Library search runs without sending anything to OpenAI."}
        </p>
        <p>
          Chats save your questions, replies and matching excerpts to your BJJ Notes account. You can delete a
          conversation in Chats.
        </p>
        <button className="button button--primary button--full" onClick={() => options.current?.close()}>
          Done
        </button>
      </dialog>
    </div>
  );
}
