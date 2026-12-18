"use client";

import { useCallback, useEffect, useState } from "react";
import type { Branch } from "./game-map";
import type { Quiz, Comparison } from "./film-room";
import type { TrainingSession, Target } from "./training";
import { request } from "./client-api";

type Records = {
  branch: Branch;
  quiz: Quiz;
  comparison: Comparison;
  session: TrainingSession;
  target: Target;
};
export type TrainingItem<T> = { id: string; data: T; updatedAt: string };

export function useTrainingItems<K extends keyof Records>(kind: K) {
  type Item = TrainingItem<Records[K]>;
  const url = "/api/training/" + kind;
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    request<Item[]>(url, { signal: controller.signal, cache: "no-store" })
      .then((rows) => {
        if (!controller.signal.aborted) {
          setItems(rows);
          setError(null);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [url]);
  const save = useCallback(
    async (data: Records[K], id: string = crypto.randomUUID()) => {
      const item = await request<Item>(url, { method: "PUT", body: JSON.stringify({ id, data }) });
      setItems((current) => [item, ...current.filter((i) => i.id !== id)]);
      return item.id;
    },
    [url],
  );
  const remove = useCallback(
    async (id: string) => {
      await request<void>(url, { method: "DELETE", body: JSON.stringify({ id }) });
      setItems((current) => current.filter((i) => i.id !== id));
    },
    [url],
  );
  return { items, loading, error, save, remove };
}
