import { z } from "zod";

import type { GameEntry } from "./client-api";
import { gameStatus, type GameStatus } from "./game-status";
import type { TrainingSession } from "./training";

export const MAX_BRANCH_LINKS = 4;
export const MAX_BRANCH_CLIPS = 8;

const clipSchema = z.strictObject({
  videoId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  name: z.string().trim().min(1).max(500),
  source: z.string().trim().max(500),
  label: z.string().trim().min(1).max(500),
  startSeconds: z.number().finite().min(0),
});
export type BranchClip = z.infer<typeof clipSchema>;

export function clipFromDivision(
  item: Pick<GameEntry, "video" | "videoId" | "label" | "startSeconds">,
): BranchClip {
  return {
    videoId: item.videoId,
    name: item.video.name,
    source: item.video.path.slice(1, -1).join(" · ").slice(0, 500),
    label: item.label,
    startSeconds: item.startSeconds,
  };
}

/** Only link out. Never embed, fetch or proxy a user-supplied URL. */
export function videoHost(value: string): string | null {
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.hostname;
  } catch {
    return null;
  }
}

export const branchSchema = z.strictObject({
  parentId: z.uuid().nullable(),
  // At the root this is a starting position. Elsewhere it is the partner's reaction.
  reaction: z.string().trim().min(1, "Add a position or reaction.").max(120),
  response: z.string().trim().max(240),
  entryId: z.uuid().nullable(),
  note: z.string().trim().max(2000),
  correction: z.string().trim().max(1000).default(""),
  clips: z.array(clipSchema).max(MAX_BRANCH_CLIPS).default([]),
  links: z.array(z.string().trim().max(2048).refine(videoHost,
    "Use a valid https:// video link without login details.")).max(MAX_BRANCH_LINKS),
});

export type Branch = z.infer<typeof branchSchema>;

export type GameNode = {
  id: string;
  data: Branch;
  entry?: GameEntry;
  status?: GameStatus;
  children: GameNode[];
  gap: boolean;
};

/** Restore a path even if another device deleted a parent or saved a cycle. */
export function buildGameMap(items: { id: string; data: Branch }[], entries: GameEntry[]) {
  const techniques = new Map(entries.map((entry) => [entry.id, entry]));
  const linked = new Set<string>();
  const nodes = new Map<string, GameNode>();
  for (const { id, data } of items) {
    const entry = data.entryId ? techniques.get(data.entryId) : undefined;
    if (entry) linked.add(entry.id);
    nodes.set(id, {
      id, data, entry,
      status: entry && gameStatus(entry.hits),
      children: [],
      gap: !entry && !data.response,
    });
  }

  // Break one edge per invalid chain, in memory only. No saved notes are lost.
  const resolved = new Set<string>();
  for (const start of nodes.values()) {
    const chain = new Set<string>();
    let current: GameNode | undefined = start;
    while (current && !resolved.has(current.id)) {
      chain.add(current.id);
      const parentId: string | null = current.data.parentId;
      if (parentId && (!nodes.has(parentId) || chain.has(parentId))) {
        current.data = { ...current.data, parentId: null };
        break;
      }
      current = parentId ? nodes.get(parentId) : undefined;
    }
    for (const id of chain) resolved.add(id);
  }

  const roots: GameNode[] = [];
  const gaps: GameNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.data.parentId && nodes.get(node.data.parentId);
    if (parent) parent.children.push(node);
    else roots.push(node);
    if (node.gap) gaps.push(node);
  }
  return { nodes, roots, gaps, unmapped: entries.filter(({ id }) => !linked.has(id)) };
}

export function branchPath(nodes: Map<string, GameNode>, node: GameNode) {
  const path = [node];
  let parent = node.data.parentId;
  while (parent) {
    const next = nodes.get(parent);
    if (!next) break;
    path.push(next);
    parent = next.data.parentId;
  }
  return path.reverse();
}

/** Moving a branch also moves all its descendants, so none can be its new parent. */
export function parentChoices(nodes: Map<string, GameNode>, editingId?: string) {
  const exclude = new Set<string>();
  const editing = editingId && nodes.get(editingId);
  const stack = editing ? [editing] : [];
  while (stack.length) {
    const next = stack.pop()!;
    exclude.add(next.id);
    stack.push(...next.children);
  }
  return [...nodes.values()].filter((node) => !exclude.has(node.id));
}

export function branchSearch(path: GameNode[]) {
  // Include enough context for "They stand up" to mean something in search.
  // Only send the position, reactions and linked techniques. Notes stay private.
  const ask = path.filter((_, i) => i === 0 || i >= path.length - 2)
    .flatMap((node) => [node.data.reaction, node.entry?.label.slice(0, 120)])
    .filter(Boolean).join(" → ");
  return `/train?${new URLSearchParams({ ask })}`;
}

/** Only journaled attempts give us a denominator. Count each session once. */
export function journalResults(entryId: string, sessions: TrainingSession[]) {
  let tried = 0;
  let worked = 0;
  for (const session of sessions) {
    if (session.context === "drilling") continue;
    const attempts = session.observations.filter((o) => o.entryId === entryId && o.outcome !== "absent");
    if (attempts.length) tried++;
    if (attempts.some((o) => o.outcome === "hit")) worked++;
  }
  return { tried, worked };
}
