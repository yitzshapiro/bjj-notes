import { Allow, parse } from "partial-json";
import { lessonPreview, type Lesson } from "./coach";

// Allow unfinished strings and containers, but never turn a citation's
// first digit into an actionable link while its number is still in flight.
export function previewLesson(sourceCount: number, publish: (lesson: Lesson) => void) {
  let previous = "";
  return (prefix: string) => {
    let partial: unknown;
    try {
      partial = parse(prefix, Allow.STR | Allow.ARR | Allow.OBJ);
    } catch {
      return;
    }
    if (!partial || typeof partial !== "object") return;
    const parsed = lessonPreview.safeParse({ points: [], cue: "", drill: "", ...partial });
    if (!parsed.success) return;
    const lesson = parsed.data;
    if (lesson.points.some(({ source }) => source < 1 || source > sourceCount)) return;
    if (!lesson.points.length && (lesson.cue || lesson.drill)) return;
    if (!lesson.cue && lesson.drill) return;
    // An escaped Unicode character can span two output deltas. Wait until
    // the pair is complete to avoid a replacement glyph in the rendered text.
    const fields = [lesson.topic, ...lesson.points.map((p) => p.detail), lesson.cue, lesson.drill];
    if (fields.some((value) => /[\uD800-\uDFFF]/u.test(value))) return;
    const next = JSON.stringify(lesson);
    if (next === previous) return;
    previous = next;
    publish(lesson);
  };
}
