import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CoachMarkdown } from "../components/coach-markdown";
import { followUp, objective, recentResults, type Exchange } from "./coach-chat";
import { targetSchema } from "./training";

const settings = { provider: "key", notes: false, results: false };
const turn: Exchange = {
  id: "example",
  question: "How do I recover guard?",
  ...settings,
  response: {
    lesson: {
      topic: "Guard recovery",
      cue: "**Frame** first.",
      drill: "1. Start side-on.\n2. Reset after each pass.",
      points: [
        { source: 2, detail: "Build a **frame**." },
        { source: 1, detail: "Get on your side." },
        { source: 2, detail: "Keep your elbow in." },
      ],
    },
    sources: [1, 2, 3].map((i) => ({
      videoId: "drive-" + i,
      videoName: "Lesson " + i,
      kind: "transcript",
      snippet: "private example",
      path: ["root", "teacher", "video"],
      startSeconds: 90 * i,
      endSeconds: null,
      sectionId: null,
    })),
  },
};
describe("conversation context", () => {
  it("includes the last three completed exchanges without copying excerpts or media IDs", () => {
    const previous = followUp(
      [1, 2, 3, 4].map((id) => ({ ...turn, question: "Turn " + id })),
      settings,
    );
    expect(previous.map((t) => t.question)).toEqual(["Turn 2", "Turn 3", "Turn 4"]);
    expect(previous[2].answer).toContain("Keep your elbow in.");
    expect(JSON.stringify(previous)).not.toMatch(/private example|drive-|teacher/);
  });
  it("ends context at provider changes and private data opt-outs", () => {
    for (const change of [
      { provider: "library" },
      { provider: "other" },
      { notes: true },
      { results: true },
    ]) {
      expect(followUp([turn, { ...turn, ...change }, turn], settings)).toHaveLength(1);
    }
    expect(
      followUp([{ ...turn, response: { sources: turn.response.sources, notice: "incomplete" } }], settings),
    ).toEqual([]);
  });
  it("sends only recent results when requested, never session notes", () => {
    const data = recentResults(
      [1, 2, 3, 4, 5].map((i) => ({
        trainedAt: "2026-02-0" + i + "T12:00:00Z",
        context: "live",
        notes: "private example",
        observations: [{ topic: "Topic " + i, outcome: "missed", entryId: null }],
      })),
    );
    expect(data).not.toMatch(/Topic 1|private example/);
    expect(data).toContain("Topic 2");
    expect(data).toContain("Topic 5");
  });
});
describe("coaching answers", () => {
  it("renders safe Markdown without provider-controlled media, links or HTML", () => {
    const html = renderToStaticMarkup(
      createElement(CoachMarkdown, {
        text: "**Frame** here.\n\n1. Turn\n2. Reset\n\n![image](https://example.invalid) [click](javascript:bad) <script>bad()</script>",
      }),
    );
    expect(html).toContain("<strong>Frame</strong>");
    expect(html).toContain("<ol>");
    expect(html).toContain("<li>Reset</li>");
    expect(html).not.toMatch(/<script|<img|href=|src=|example\.invalid|javascript:/);
  });
  it("pins in citation order, combines shared clips and strips Markdown for the editable goal", () => {
    const goal = targetSchema.parse(objective(turn));
    expect(goal.clips.map((c) => c.videoId)).toEqual(["drive-2", "drive-1"]);
    expect(goal.clips[0].detail).toBe("Build a frame. Keep your elbow in.");
    expect(goal.clips[0].startSeconds).toBe(180);
    expect(goal.cue).toBe("Frame first.");
    expect(goal.drill).toBe("Start side-on.\nReset after each pass.");
    expect(JSON.stringify(goal)).not.toContain("private example");
  });
  it("keeps individual clips eligible as goals in library mode", () => {
    const goal = objective({ ...turn, response: { sources: turn.response.sources } }, 3);
    expect(goal.clips[0].videoId).toBe("drive-3");
    expect(goal.topic).toBe(turn.question);
  });
});
