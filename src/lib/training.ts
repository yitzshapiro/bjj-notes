import { z } from "zod";
import { classify, TAGS } from "./classify";
import type { GameEntry } from "./client-api";

export const outcomeNames = { hit: "Worked", missed: "Tried and missed", absent: "No opportunity" };
export const observationSchema = z.strictObject({
  topic: z.string().trim().min(1).max(160),
  outcome: z.enum(["hit", "missed", "absent"]),
  entryId: z.uuid().nullable(),
});
export const sessionSchema = z
  .strictObject({
    trainedAt: z.iso.datetime({ offset: true }),
    context: z.enum(["live", "positional", "competition", "drilling"]),
    notes: z.string().trim().max(6000),
    observations: z.array(observationSchema).max(12),
  })
  .refine((s) => s.notes || s.observations.length, "Add a note or a result.");
export type TrainingSession = z.infer<typeof sessionSchema>;
export type Observation = z.infer<typeof observationSchema>;

export const clipSchema = z.strictObject({
  videoId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  videoName: z.string().min(1).max(500),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().nonnegative().nullable().optional(),
  sectionId: z.uuid().nullable(),
  detail: z.string().max(2000).optional(),
});
export const targetSchema = z.strictObject({
  topic: z.string().trim().min(1).max(160),
  cue: z.string().trim().max(500),
  drill: z.string().trim().max(800),
  clips: z.array(clipSchema).max(4),
});
export type Target = z.infer<typeof targetSchema>;
export const targetId = "c2b09faf-6f09-4422-8c73-bfb9f849e3a3";

export function topicKey(value: string) {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/knee ?slice/g, "knee cut")
    .replace(/arm bar/g, "armbar")
    .replace(/halfguard/g, "half guard");
}

/** Safe, editable suggestions for offline journal capture. Ambiguous clauses stay in the note. */
export function suggestResults(text: string): Observation[] {
  const results: Observation[] = [];
  for (const line of text.split(/[.!?;,\n]|\b(?:but|then|and I)\b/i)) {
    const outcome = /never got (?:there|to|a chance)|no (?:opportunity|chance)/i.test(line)
      ? "absent"
      : /couldn['’]?t|didn['’]?t|struggl|trouble|got (?:passed|swept|caught|stuck|stalled|submitted|tapped)|failed|lost|missed|kept (?:getting|losing)/i.test(
            line,
          )
        ? "missed"
        : /\b(hit|landed|worked|finished|escaped|swept (?:him|her|them)|got the tap)\b/i.test(line)
          ? "hit"
          : null;
    if (!outcome) continue;
    const slugs = classify({ label: line.replace(/-/g, " "), path: [] }).map((tag) => tag.slug);
    const labels = TAGS.filter((t) => slugs.includes(t.slug));
    const topic = labels.find((t) => t.kind === "technique") ?? labels.find((t) => t.kind === "position");
    if (topic && !results.some((r) => r.topic === topic.label && r.outcome === outcome)) {
      results.push({ outcome, topic: topic.label, entryId: null });
    }
  }
  return results.slice(0, 12);
}

export function matchGame(topic: string, game: GameEntry[]) {
  const key = topicKey(topic);
  const exact = game.filter((entry) => topicKey(entry.label) === key);
  if (exact.length === 1) return exact[0].id;
  const matches = game.filter(
    (entry) => key.length >= 5 && (" " + topicKey(entry.label) + " ").includes(" " + key + " "),
  );
  return matches.length === 1 ? matches[0].id : null;
}

/** One vote per topic and session. A lack of opportunity is separate from attempts. */
export function trainingTrends(sessions: TrainingSession[]) {
  const groups = new Map<
    string,
    { topic: string; hit: number; missed: number; absent: number; recent: Observation["outcome"][] }
  >();
  for (const session of sessions
    .filter((s) => s.context !== "drilling")
    .sort((a, b) => Date.parse(b.trainedAt) - Date.parse(a.trainedAt))
    .slice(0, 12)) {
    const byTopic = new Map<string, Observation>();
    const weight = { hit: 3, missed: 2, absent: 1 };
    for (const item of session.observations) {
      const key = topicKey(item.topic);
      const previous = byTopic.get(key);
      if (!previous || weight[item.outcome] > weight[previous.outcome]) byTopic.set(key, item);
    }
    for (const [key, item] of byTopic) {
      const group = groups.get(key) ?? {
        topic: item.topic,
        hit: 0,
        missed: 0,
        absent: 0,
        recent: [] as Observation["outcome"][],
      };
      group[item.outcome]++;
      group.recent.push(item.outcome);
      groups.set(key, group);
    }
  }
  const need = (g: { recent: Observation["outcome"][] }) =>
    g.recent.reduce((n, o, i) => n + (o === "missed" ? 3 : o === "absent" ? 1 : -2) / (i + 1), 0);
  return [...groups.values()].sort((a, b) => need(b) - need(a));
}

export function hitIds(session: TrainingSession) {
  return [
    ...new Set(session.observations.flatMap((o) => (o.outcome === "hit" && o.entryId ? [o.entryId] : []))),
  ];
}
