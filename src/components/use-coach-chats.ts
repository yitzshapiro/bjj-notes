"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "@/lib/client-api";
import type { ChatSummary, Conversation, Exchange } from "@/lib/coach-chat";

const url = "/api/coach/chats";
type Opening = { id: string | undefined; error?: string; missing?: boolean };
type Pending = { chat: Conversation; error?: string; conflict?: boolean };

function pointTo(id: string | null) {
  if (window.location.pathname === "/coach")
    window.history.replaceState(null, "", id ? "/coach?chat=" + encodeURIComponent(id) : "/coach");
}

async function summaries(signal: AbortSignal) {
  return (await request<{ chats: ChatSummary[] }>(url, { signal, cache: "no-store" })).chats;
}

async function read(id: string, signal: AbortSignal) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError("This chat link is invalid.", 400);
  return (
    await request<{ chat: Conversation }>(url + "/" + encodeURIComponent(id), { signal, cache: "no-store" })
  ).chat;
}

function message(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

// undefined opens the most recent thread. null is an intentional blank chat,
// including prompts arriving from a journal entry or training goal.
export function useCoachChats(initial: string | null | undefined, generating: boolean) {
  const [opening, setOpening] = useState<Opening | null>(() => (initial === null ? null : { id: initial }));
  const [saved, setSaved] = useState<Conversation>();
  const [pending, setPending] = useState<Pending>();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const refreshRequest = useRef<AbortController | null>(null);
  const busy = generating || !!pending || (!!opening && !opening.error);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!opening || opening.error) return;
    const requested = opening.id;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const id = requested ?? (await summaries(signal))[0]?.id;
        const chat = id ? await read(id, signal) : undefined;
        if (signal.aborted) return;
        setSaved(chat);
        setOpening(null);
        pointTo(chat?.id ?? null);
      } catch (e) {
        if (!signal.aborted)
          setOpening({
            id: requested,
            error: message(e, "Couldn’t open your chat. Check your connection."),
            missing: e instanceof ApiError && (e.status === 404 || e.status === 400),
          });
      }
    }
    void load();
    return () => controller.abort();
  }, [opening]);

  function stopRefresh() {
    refreshRequest.current?.abort();
    refreshRequest.current = null;
    setLoading(false);
    setSyncError("");
  }

  function open(id: string | null | undefined) {
    stopRefresh();
    setSaved(undefined);
    setPending(undefined);
    setOpening(id === null ? null : { id });
    if (id !== undefined) pointTo(id);
  }

  // History requests read titles only. Fetch messages again only if the last
  // turn changed while this tab was away. Never replace an in-flight answer.
  const refresh = useCallback(async () => {
    if (busy) return;
    refreshRequest.current?.abort();
    const controller = new AbortController();
    refreshRequest.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError("");
    try {
      const items = await summaries(signal);
      if (signal.aborted) return;
      setChats(items);
      setSyncError("");
      if (saved) {
        const latest = items.find((chat) => chat.id === saved.id);
        if (!latest) {
          setSaved(undefined);
          setOpening({ id: saved.id, error: "This chat was deleted on another device.", missing: true });
        } else if (latest.lastTurnId !== saved.turns.at(-1)?.id) {
          const updated = await read(saved.id, signal);
          if (!signal.aborted) setSaved(updated);
        }
      }
    } catch (e) {
      if (!signal.aborted) {
        const problem = message(e, "Couldn’t refresh your chats. Check your connection.");
        setError(problem);
        if (saved) setSyncError(problem);
      }
    } finally {
      if (!signal.aborted) {
        refreshRequest.current = null;
        setLoading(false);
      }
    }
  }, [busy, saved]);

  useEffect(() => {
    function resume() {
      if (document.visibilityState === "visible" && !refreshRequest.current) void refresh();
    }
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
      refreshRequest.current?.abort();
      refreshRequest.current = null;
    };
  }, [refresh]);

  async function write(chat: Conversation) {
    stopRefresh();
    setPending({ chat });
    const body = JSON.stringify({
      previousTurnId: chat.turns.at(-2)?.id ?? null,
      turn: chat.turns.at(-1),
    });
    try {
      await request<void>(url + "/" + chat.id, {
        method: "PUT",
        body,
        keepalive: new Blob([body]).size < 60_000,
      });
      if (!mounted.current) return;
      setSaved(chat);
      setPending(undefined);
      pointTo(chat.id);
    } catch (e) {
      setPending({
        chat,
        error: message(e, "Couldn’t save this answer. Check your connection."),
        conflict: e instanceof ApiError && (e.status === 404 || e.status === 409),
      });
    }
  }

  async function remove(chat: ChatSummary) {
    stopRefresh();
    try {
      await request<void>(url + "/" + chat.id, {
        method: "DELETE",
        body: JSON.stringify({ lastTurnId: chat.lastTurnId }),
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) void refresh();
      if (!(e instanceof ApiError && e.status === 404))
        throw new Error(message(e, "Couldn’t delete this chat. Check your connection."));
    }
    stopRefresh();
    setChats((prev) => prev.filter((c) => c.id !== chat.id));
  }

  return {
    current: pending?.chat ?? saved,
    chats,
    loading,
    error,
    syncError,
    opening,
    pending,
    busy,
    open,
    refresh,
    remove,
    stopRefresh,
    append: (turn: Exchange) =>
      write({ id: saved?.id ?? crypto.randomUUID(), turns: [...(saved?.turns ?? []), turn] }),
    retry: () => {
      if (!pending?.error) return;
      const { chat, conflict } = pending;
      return write(conflict ? { id: crypto.randomUUID(), turns: chat.turns.slice(-1) } : chat);
    },
    discard: () => open(saved?.id ?? null),
  };
}
