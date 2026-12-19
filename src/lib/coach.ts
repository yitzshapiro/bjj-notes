import { z } from "zod";
import type { CoachSource } from "./coach-search";

export const coachProvider = z.union([z.literal("library"), z.literal("key"), z.uuid()]);
const turn = z.strictObject({ question: z.string().max(800), answer: z.string().max(3500) });
export type CoachTurn = z.infer<typeof turn>;

export function recentTurns(history: CoachTurn[]): CoachTurn[] {
  return history.slice(-3).map(({ question, answer }) => ({
    question: question.slice(0, 800),
    answer: answer.slice(0, 3500),
  }));
}

// The search engine treats these as lower-priority hints. A short follow-up
// like "what if they post?" still needs the technique from the previous turn.
export function historyHints(history: CoachTurn[]) {
  return recentTurns(history)
    .reverse()
    .flatMap(({ question, answer }) => [question, answer.replace(/[*#_`]/g, "").trim()])
    .filter(Boolean);
}

export const coachRequest = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("lesson"),
    provider: coachProvider,
    question: z.string().trim().min(2).max(800),
    includeNotes: z.boolean(),
    context: z.string().max(1500),
    history: z.array(turn).max(3).default([]),
    stream: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("journal"),
    provider: coachProvider,
    notes: z.string().trim().min(1).max(6000),
  }),
]);

export const resultSchema = z.strictObject({
  observations: z
    .array(
      z.strictObject({
        topic: z.string().min(1).max(160),
        outcome: z.enum(["hit", "missed", "absent"]),
      }),
    )
    .max(12),
});
// Structured output follows schema order. The supporting source must be
// known before the first word of the corresponding point can be displayed.
const point = z.strictObject({ source: z.number().int(), detail: z.string().min(1).max(500) });
export const lessonSchema = z.strictObject({
  topic: z.string().min(1).max(160),
  points: z.array(point).max(4),
  cue: z.string().min(1).max(500),
  drill: z.string().min(1).max(800),
});
export type Lesson = z.infer<typeof lessonSchema>;
export type CoachResponse = { sources: CoachSource[]; lesson?: Lesson; notice?: string };
export const lessonPreview = lessonSchema.extend({
  cue: z.string().max(500),
  drill: z.string().max(800),
});

const sourceSchema = z.object({
  videoId: z.string(),
  videoName: z.string(),
  path: z.array(z.string()),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().nullable(),
  snippet: z.string(),
  kind: z.enum(["division", "note", "transcript"]),
  sectionId: z.string().nullable(),
});

export const coachResponse = z.object({
  sources: z.array(sourceSchema),
  lesson: lessonSchema.optional(),
  notice: z.string().optional(),
});

// Excerpts and Drive metadata only travel once. Each following line is a
// self-contained preview or the authoritative result of the completed call.
export const coachFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("sources"), sources: coachResponse.shape.sources }),
  z.strictObject({ type: z.literal("progress"), lesson: lessonPreview }),
  coachResponse.omit({ sources: true }).extend({ type: z.literal("done") }),
]);
export type CoachFrame = z.infer<typeof coachFrame>;

export function groundedLesson(data: unknown, sources: CoachSource[]) {
  const lesson = lessonSchema.parse(data);
  if (!lesson.points.length || lesson.points.some((p) => !sources[p.source - 1])) return undefined;
  return lesson;
}
