import { z } from "zod";
import type { LibraryNode } from "./client-api";
import { formatDuration } from "./format";

const driveId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const time = z.number().nonnegative().max(86_400);
const intervals = [1, 3, 7, 14, 30, 60] as const;

export const quizSchema = z.object({
  videoId: driveId,
  startSeconds: time,
  pauseSeconds: time,
  question: z.string().trim().min(1).max(350),
  answer: z.string().trim().min(1).max(1500),
  step: z.int().min(0).max(intervals.length),
  dueAt: z.iso.datetime().nullable(),
  starter: z.enum(["post", "knee", "alignment", "lead"]).nullable(),
}).strict().refine((q) => q.startSeconds < q.pauseSeconds, {
  message: "The pause must come after the start of the clip.",
});

export const comparisonSchema = z.object({
  instructionId: driveId,
  instructionAt: time,
  // A null reference means a local video that must be reselected at review time.
  // No local path, file data or signed playback link belongs in the database.
  rollId: driveId.nullable(),
  rollAt: time,
  name: z.string().trim().min(1).max(120),
  feedback: z.string().trim().max(4000),
}).strict();

export type Quiz = z.infer<typeof quizSchema>;
export type Comparison = z.infer<typeof comparisonSchema>;
export type Film = Pick<LibraryNode, "id" | "name" | "durationSeconds"> & { folder: string };

export function filmsFromLibrary(root: LibraryNode): Film[] {
  const films: Film[] = [];
  function visit(node: LibraryNode, folder: string[]) {
    if (node.kind === "video") {
      const { id, name, durationSeconds } = node;
      films.push({ id, name, durationSeconds, folder: folder.join(" / ") });
    } else {
      const path = node === root ? folder : [...folder, node.name];
      node.children.forEach((child) => visit(child, path));
    }
  }
  visit(root, []);
  return films;
}

// Cue boundaries checked against the corresponding local SRT files. Resolve
// against the signed-in library, never a hard-coded Drive id or a fuzzy match.
const starters: (Omit<Quiz, "videoId" | "step" | "dueAt"> & { name: string })[] = [
  {
    starter: "post", name: "25 Buchecha Match.mp4",
    startSeconds: 215, pauseSeconds: 238,
    question: "The arm drag made Buchecha post his right hand. Which grip does Ryan switch to, and why?",
    answer: "Ryan keeps his right knee and elbow connected and switches to a pinch headlock. When Buchecha pushes back, Ryan uses that pressure for a shoulder crunch sweep.",
  },
  {
    starter: "knee", name: "29 Buchecha Match Cont.mp4",
    startSeconds: 449, pauseSeconds: 467,
    question: "Buchecha steps up against the arm drag. Which pass is Ryan watching for?",
    answer: "Ryan expects Buchecha to strip the drag grip, win an underhook and drive into a knee slice. Watch the hand fight before the leg entry.",
  },
  {
    starter: "alignment", name: "Volume 7 - Toreando Guard Pass Retention, Knee Slice Pass Retention.mp4",
    startSeconds: 2170, pauseSeconds: 2192,
    question: "Danaher has slowed the knee slice. What needs to change about the alignment of his legs?",
    answer: "He posts on the shoulder and opposite hip, then squares up. With both legs level again, there is no bottom leg for the passer to slide across.",
  },
  {
    starter: "lead", name: "29 Buchecha Match Cont.mp4",
    startSeconds: 811, pauseSeconds: 844,
    question: "Time is running out. Which guard does Ryan use to limit Buchecha’s mobility?",
    answer: "He locks closed guard. This makes Buchecha work to stand and open it, giving Ryan a chance to upset his balance.",
  },
];

export function starterQuizzes(films: Film[], saved: Quiz[]): Quiz[] {
  return starters.flatMap(({ name, ...card }) => {
    if (saved.some((quiz) => quiz.starter === card.starter)) return [];
    const matches = films.filter((film) => film.name === name);
    const film = matches[0];
    if (matches.length !== 1 || (film.durationSeconds ?? Infinity) <= card.pauseSeconds) return [];
    return [{ ...card, videoId: film.id, step: 0, dueAt: null }];
  });
}

export function nextIntervalDays(quiz: Quiz) {
  return intervals[Math.min(quiz.step, intervals.length - 1)];
}

/** Success increases the interval. A miss returns in ten minutes, then starts over. */
export function gradeQuiz(quiz: Quiz, recalled: boolean, now: number): Quiz {
  const delay = recalled ? nextIntervalDays(quiz) * 86_400_000 : 10 * 60_000;
  return {
    ...quiz,
    step: recalled ? Math.min(quiz.step + 1, intervals.length) : 0,
    dueAt: new Date(now + delay).toISOString(),
  };
}

/** Stop on both ordinary playback and a scrub past the question. Tolerate
 * sub-frame rounding when the browser reports back the seek we just made. */
export function pauseAtDecision(video: Pick<HTMLVideoElement, "currentTime" | "pause">, stop?: number) {
  if (stop === undefined || video.currentTime < stop) return;
  video.pause();
  if (video.currentTime - stop > 0.01) video.currentTime = stop;
}

/** Accept seconds, m:ss or h:mm:ss, including decimal seconds. */
export function parseMark(value: string) {
  const clean = value.trim();
  if (!/^(?:\d+:)?(?:\d+:)?\d+(?:\.\d+)?$/.test(clean)) return null;
  const parts = clean.split(":").map(Number);
  if (parts.slice(1).some((part) => part >= 60)) return null;
  const seconds = parts.reduce((total, part) => total * 60 + part, 0);
  return seconds <= 86_400 ? seconds : null;
}

export function formatMark(value: number) {
  const tenths = Math.round(value * 10);
  return formatDuration(tenths / 10) + (tenths % 10 ? "." + (tenths % 10) : "");
}
