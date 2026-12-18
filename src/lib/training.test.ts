import { describe, expect, it } from "vitest";
import type { GameEntry } from "./client-api";
import {
  hitIds,
  matchGame,
  sessionSchema,
  suggestResults,
  targetSchema,
  topicKey,
  trainingTrends,
  type Observation,
  type TrainingSession,
} from "./training";

const linked = "181e157b-882e-4a31-a8ac-29f037ba3908";
const missed: Observation = { topic: "Knee slice defense", outcome: "missed", entryId: linked };
const hit: Observation = { topic: "Knee-cut defense", outcome: "hit", entryId: linked };
const absent: Observation = { ...missed, outcome: "absent" };
function session(day: number, ...observations: Observation[]): TrainingSession {
  return {
    trainedAt: new Date(2026, 11, day, 12).toISOString(),
    context: "live",
    notes: "",
    observations,
  };
}

describe("training journal", () => {
  it("keeps a note without claiming a result, but rejects empty records and arbitrary events", () => {
    expect(sessionSchema.safeParse({ ...session(1), notes: "Class notes." }).success).toBe(true);
    expect(sessionSchema.safeParse(session(1)).success).toBe(false);
    expect(sessionSchema.safeParse(session(1, { ...hit, entryId: "garbage" })).success).toBe(false);
    expect(sessionSchema.safeParse({ ...session(1, hit), hits: 100 }).success).toBe(false);
  });
  it("suggests outcomes from a note without assigning any hits", () => {
    expect(
      suggestResults(
        "Got swept twice from half guard. Hit a triangle from closed guard. Had trouble escaping mount.",
      ),
    ).toEqual([
      { topic: "Half guard", outcome: "missed", entryId: null },
      { topic: "Triangle", outcome: "hit", entryId: null },
      { topic: "Mount", outcome: "missed", entryId: null },
    ]);
    expect(suggestResults("Maybe work on triangles and arm bars next class.")).toEqual([]);
  });
  it("distinguishes no chances, drilling, hits and missed attempts", () => {
    const trends = trainingTrends([
      session(1, missed),
      session(4, absent),
      session(3, hit),
      { ...session(2, hit), context: "drilling" },
    ]);
    expect(trends).toEqual([
      { topic: absent.topic, missed: 1, hit: 1, absent: 1, recent: ["absent", "hit", "missed"] },
    ]);
  });
  it("counts only one linked success per session even if mentioned multiple times", () => {
    const report = session(1, absent, missed, hit, hit, { ...hit, entryId: null });
    expect(hitIds(report)).toEqual([linked]);
    expect(hitIds(session(2, absent, missed))).toEqual([]);
    expect(trainingTrends([report])[0].recent).toEqual(["hit"]);
  });
  it("prioritizes recent failures over recent successes and bounds the history", () => {
    const sessions = Array.from({ length: 14 }, (_, i) =>
      session(i + 1, i === 13 ? missed : hit, { ...hit, topic: "Arm bar" }),
    );
    expect(trainingTrends(sessions).map((x) => x.topic)).toEqual(["Knee slice defense", "Arm bar"]);
    expect(trainingTrends(sessions)[0].recent.length).toBe(12);
  });
  it("does not guess between competing My Game entries", () => {
    const game = [
      { id: linked, label: "Triangle from closed guard" },
      { id: "other", label: "Triangle from mount" },
    ] as GameEntry[];
    expect(matchGame("Triangle", game)).toBeNull();
    expect(matchGame("Triangle from CLOSED guard", game)).toBe(linked);
    expect(topicKey("arm bar")).toBe(topicKey("Armbar"));
  });
  it("keeps precise timestamps and rejects playback URLs in a pinned lesson", () => {
    const clip = { videoId: "video_X", videoName: "Vol. 1", sectionId: null, startSeconds: 0.25 };
    const data = { topic: "Grip", cue: "First contact", drill: "Reset after contact.", clips: [clip] };
    expect(targetSchema.parse(data)).toEqual(data);
    expect(targetSchema.safeParse({ ...data, clips: [{ ...clip, src: "sensitive" }] }).success).toBe(false);
    expect(targetSchema.safeParse({ ...data, clips: [{ ...clip, videoId: "../elsewhere" }] }).success).toBe(
      false,
    );
  });
});
