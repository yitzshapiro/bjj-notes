import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { CoachResponse, CoachTurn, Lesson } from "./coach";
import type { Target, TrainingSession } from "./training";

export type ContextOptions = { provider: string; notes: boolean; results: boolean };
export type Exchange = ContextOptions & {
  id: string;
  question: string;
  response: CoachResponse;
};
export type Conversation = { id: string; turns: Exchange[] };
export type ChatSummary = {
  id: string;
  title: string;
  updatedAt: string;
  turnCount: number;
  lastTurnId: string;
};

export function lessonText(lesson: Lesson) {
  return [lesson.topic, ...lesson.points.map((p) => p.detail), lesson.cue, lesson.drill].join("\n\n");
}

// Avoid sending earlier private context to a different provider, or continuing
// to use it after the person has turned off notes or session results.
export function followUp(turns: Exchange[], options: ContextOptions): CoachTurn[] {
  const previous: CoachTurn[] = [];
  for (let i = turns.length - 1; i >= 0 && previous.length < 3; i--) {
    const turn = turns[i];
    if (
      turn.provider !== options.provider ||
      (turn.notes && !options.notes) ||
      (turn.results && !options.results)
    )
      break;
    const { lesson, notice, sources } = turn.response;
    if (!sources.length || (notice && !lesson)) continue;
    previous.unshift({ question: turn.question, answer: lesson ? lessonText(lesson).slice(0, 3500) : "" });
  }
  return previous;
}

export function recentResults(sessions: TrainingSession[]) {
  return [...sessions]
    .sort((a, b) => Date.parse(b.trainedAt) - Date.parse(a.trainedAt))
    .slice(0, 4)
    .filter((x) => x.observations.length > 0)
    .map((x) => x.context + " • " + x.observations.map((o) => o.topic + " " + o.outcome).join(", "))
    .join("\n")
    .slice(0, 1500);
}

export function citedClips(response: CoachResponse) {
  return [
    ...new Set(response.lesson?.points.map((p) => p.source).filter((n) => response.sources[n - 1]) ?? []),
  ];
}

// Saved objectives are editable plain text. Preserve line breaks between
// Markdown blocks and list items, without copying formatting marks or URLs.
function plain(value: string) {
  return fromMarkdown(value)
    .children.flatMap((node) => (node.type === "list" ? node.children : [node]))
    .map((n) => toString(n, { includeHtml: false }))
    .filter(Boolean)
    .join("\n")
    .trim();
}
export function objective(turn: Exchange, source?: number): Target {
  const { sources, lesson } = turn.response;
  const numbers = source === undefined ? citedClips(turn.response) : [source];
  const clips = numbers.slice(0, 4).map((n) => {
    const { videoId, videoName, sectionId, startSeconds, endSeconds } = sources[n - 1];
    const details = lesson?.points
      .filter((p) => p.source === n)
      .map((p) => plain(p.detail))
      .join(" ")
      .slice(0, 2000);
    return { videoId, videoName, sectionId, startSeconds, endSeconds, detail: details };
  });
  return {
    topic: (lesson?.topic || turn.question).slice(0, 160),
    cue: lesson ? plain(lesson.cue).slice(0, 500) : "",
    drill: lesson ? plain(lesson.drill).slice(0, 800) : "",
    clips,
  };
}
