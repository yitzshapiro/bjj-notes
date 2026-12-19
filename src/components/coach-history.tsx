"use client";

import { History, LoaderCircle, MessageCircle, Search, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ChatSummary } from "@/lib/coach-chat";
import { formatDate } from "@/lib/format";
import s from "./coach.module.css";
import styles from "./coach-history.module.css";

type HistoryProps = {
  chats: ChatSummary[];
  activeId: string | null;
  loading: boolean;
  error: string;
  onOpen: () => void;
  onSelect: (id: string) => void;
  onDelete: (chat: ChatSummary) => Promise<void>;
  disabled: boolean;
};

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function ChatDetails({ chat }: { chat: ChatSummary }) {
  const date = new Date(chat.updatedAt);
  return (
    <span className={styles.details}>
      {Number.isFinite(date.getTime()) && (
        <time dateTime={chat.updatedAt}>
          {formatDate(date)} · {clock.format(date)}
        </time>
      )}
      <span>
        {chat.turnCount} {chat.turnCount === 1 ? "question" : "questions"}
      </span>
    </span>
  );
}

export function CoachHistory({
  chats,
  activeId,
  loading,
  error,
  onOpen,
  onSelect,
  onDelete,
  disabled,
}: HistoryProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [candidate, setCandidate] = useState<ChatSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState("");
  const latest = candidate && chats.find((chat) => chat.id === candidate.id);
  const changed = candidate && !deleting && latest?.lastTurnId !== candidate.lastTurnId;
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = chats.filter((chat) => {
    const title = chat.title.toLowerCase();
    return terms.every((term) => title.includes(term));
  });
  // Keep the search field still as results narrow. The list can shrink further for a mobile keyboard.
  const rows = Math.max(2, Math.min(6, chats.length));

  function openHistory() {
    setQuery("");
    dialog.current?.showModal();
    // Leave the mobile keyboard closed until the user taps the search field.
    if (window.matchMedia("(pointer: fine)").matches) search.current?.focus();
    onOpen();
  }

  useEffect(() => {
    if (candidate) confirmation.current?.showModal();
  }, [candidate]);

  async function deleteChat() {
    if (!candidate || changed || deleting || disabled || loading) return;
    setDeleting(true);
    setFailure("");
    try {
      // Send the version the user confirmed, even if another device added a turn.
      await onDelete(candidate);
      confirmation.current?.close();
      closeButton.current?.focus({ preventScroll: true });
    } catch (reason) {
      setFailure(
        reason instanceof Error && reason.message ? reason.message : "Couldn’t delete this chat. Try again.",
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={s.tool}
        aria-haspopup="dialog"
        aria-controls={id}
        disabled={disabled}
        onClick={openHistory}
      >
        <History size={17} aria-hidden="true" /> Chats
      </button>
      <dialog id={id} ref={dialog} aria-labelledby={id + "-title"} className={styles.dialog}>
        <header className={styles.header}>
          <h2 id={id + "-title"}>Chat history</h2>
          <button
            type="button"
            ref={closeButton}
            className="icon-button"
            aria-label="Close chat history"
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </button>
        </header>
        <label className={styles.search}>
          <Search size={16} aria-hidden="true" />
          <input
            ref={search}
            type="search"
            aria-label="Search chat titles"
            placeholder="Search chat titles"
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className={styles.results} style={{ height: rows * 4.75 + "rem" }}>
          {loading ? (
            <div className={styles.status} role="status">
              <LoaderCircle size={16} className="spin" aria-hidden="true" /> Loading chats…
            </div>
          ) : error ? (
            <div className={styles.status}>
              <p role="alert">{error}</p>
              <button type="button" className="button button--secondary" disabled={disabled} onClick={onOpen}>
                Try again
              </button>
            </div>
          ) : !matches.length ? (
            <div className={styles.status} role="status">
              <MessageCircle size={22} aria-hidden="true" />
              <strong>{chats.length ? "No matching chats" : "No chats yet"}</strong>
              {chats.length ? (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setQuery("");
                    search.current?.focus();
                  }}
                >
                  Clear search
                </button>
              ) : (
                <p>Your conversations with Coach will appear here.</p>
              )}
            </div>
          ) : (
            <ul className={styles.list} aria-label="Recent chats">
              {matches.map((chat) => (
                <li className={styles.row} key={chat.id} data-current={chat.id === activeId || undefined}>
                  <button
                    type="button"
                    className={styles.select}
                    aria-current={chat.id === activeId}
                    disabled={disabled}
                    onClick={() => {
                      dialog.current?.close();
                      onSelect(chat.id);
                    }}
                  >
                    <span className={styles.title} title={chat.title}>
                      {chat.title}
                    </span>
                    <ChatDetails chat={chat} />
                  </button>
                  <button
                    type="button"
                    className={styles.remove}
                    title="Delete chat"
                    aria-label={`Delete chat “${chat.title}”`}
                    aria-haspopup="dialog"
                    disabled={disabled}
                    onClick={() => setCandidate(chat)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </dialog>
      <dialog
        ref={confirmation}
        className={styles.confirm}
        role="alertdialog"
        aria-labelledby={id + "-confirm"}
        aria-describedby={id + "-description"}
        onCancel={(event) => {
          if (deleting) event.preventDefault();
        }}
        onClose={() => {
          setCandidate(null);
          setFailure("");
        }}
      >
        <h2 id={id + "-confirm"}>Delete chat?</h2>
        <div id={id + "-description"}>
          <strong>{candidate?.title}</strong>
          <p>
            This permanently deletes every message in this chat across your devices. The original clips stay
            in Google Drive.
          </p>
        </div>
        {changed ? (
          <p role="alert">
            {latest
              ? "This chat has new messages. Review them before deleting."
              : "This chat was already deleted on another device."}
          </p>
        ) : failure ? (
          <p role="alert">{failure}</p>
        ) : null}
        <div className={styles.actions}>
          <button
            type="button"
            className="button button--secondary"
            disabled={deleting}
            onClick={() => confirmation.current?.close()}
          >
            {changed ? "Back to chats" : "Cancel"}
          </button>
          {changed ? (
            latest && (
              <button
                type="button"
                className="button button--primary"
                disabled={disabled || loading}
                onClick={() => {
                  confirmation.current?.close();
                  dialog.current?.close();
                  onSelect(latest.id);
                }}
              >
                Review chat
              </button>
            )
          ) : (
            <button
              type="button"
              className={styles.delete}
              disabled={deleting || disabled || loading}
              onClick={() => void deleteChat()}
            >
              {deleting ? "Deleting…" : "Delete chat"}
            </button>
          )}
        </div>
      </dialog>
    </>
  );
}
