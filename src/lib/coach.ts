import { z } from "zod";
import type { CoachSource } from "./coach-search";

const provider = z.union([z.literal("library"), z.literal("key"), z.uuid()]);
export const coachRequest = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("lesson"),
    provider,
    question: z.string().trim().min(2).max(800),
    includeNotes: z.boolean(),
    context: z.string().max(1500),
  }),
  z.strictObject({ action: z.literal("journal"), provider, notes: z.string().trim().min(1).max(6000) }),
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
export const lessonSchema = z.strictObject({
  topic: z.string().min(1).max(160),
  cue: z.string().min(1).max(500),
  drill: z.string().min(1).max(800),
  points: z.array(z.strictObject({ detail: z.string().min(1).max(500), source: z.number().int() })).max(4),
});
export type Lesson = z.infer<typeof lessonSchema>;
export type CoachResponse = { sources: CoachSource[]; lesson?: Lesson; notice?: string };

export function groundedLesson(data: unknown, sources: CoachSource[]) {
  const lesson = lessonSchema.parse(data);
  if (!lesson.points.length || lesson.points.some((p) => !sources[p.source - 1])) return undefined;
  return lesson;
}
