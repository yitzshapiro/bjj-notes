import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/coach/route";
import { coachRequest, type CoachResponse, type Lesson } from "./coach";
import { previewLesson } from "./coach-lesson-preview";
import { searchCoachLibrary, type CoachSource } from "./coach-search";
import type { CaptionSql } from "./caption-store";
import { requestCoach } from "./coach-stream-client";

const find = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-guard", () => ({ requireAuth: vi.fn(), AuthRequiredError: class extends Error {} }));
vi.mock("@/lib/coach-search", () => ({ findCoachSources: find }));
vi.mock("@/lib/coach", async () => import("./coach"));
vi.mock("@/lib/coach-provider", async () => import("./coach-provider"));
vi.mock("./coach-auth", () => ({ getPlanToken: vi.fn() }));

const sources: CoachSource[] = [
  {
    videoId: "opaque-id",
    videoName: "Sumi Gaeshi 柔道",
    path: ["Private", "Instructor", "Sumi Gaeshi"],
    startSeconds: 3.5,
    endSeconds: 40,
    kind: "transcript",
    snippet: "Keep the elbow close.",
    sectionId: null,
  },
];
const lesson: Lesson = {
  topic: "Guard retention",
  points: [{ source: 1, detail: 'Keep **your elbow** close.\n- Reset after a "pass".' }],
  cue: "Elbow close",
  drill: "1. Start from guard.\n2. Reset after each pass.",
};
const input = {
  provider: "key",
  question: "What if they post?",
  includeNotes: false,
  context: "",
  history: [{ question: "How can I land a butterfly sweep?", answer: "**Sumi gaeshi**" }],
};
const encode = (value: string) => new TextEncoder().encode(value);
const updates = vi.fn<(response: CoachResponse) => void>();
const transport = vi.fn<typeof fetch>();
let abort: AbortController;

beforeEach(() => {
  abort = new AbortController();
  find.mockReset().mockResolvedValue(sources);
  updates.mockReset();
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  vi.stubEnv("OPENAI_CUSTOM_HEADERS", "");
  vi.stubGlobal("fetch", transport.mockReset().mockRejectedValue(new Error("Unexpected fetch")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// Connect the browser reader to the actual route and SDK, replacing only the
// transports and external data. The upstream can pause between real SSE events.
function upstream() {
  let events!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      events = controller;
    },
  });
  transport.mockImplementation(async (url, options) => {
    if (url === "/api/coach") return POST(new Request("https://example.invalid/api/coach", options));
    if (String(url) !== "https://api.openai.com/v1/responses") throw new Error("Unexpected URL");
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  });
  const send = (type: string, delta = "") => {
    events.enqueue(encode(`event: ${type}\ndata: ${JSON.stringify({ type, delta })}\n\n`));
  };
  return {
    delta: (text: string) => send("response.output_text.delta", text),
    finish(type = "response.completed") {
      send(type);
      events.close();
    },
  };
}

describe("streamed coaching", () => {
  it("publishes clips before model output and cited Markdown while the upstream is still open", async () => {
    const upstreamStream = upstream();
    const pending = requestCoach(input, abort.signal, updates);
    await vi.waitFor(() => expect(updates).toHaveBeenCalledWith({ sources }));
    expect(find).toHaveBeenCalledWith(input.question, false, [input.history[0].question, "Sumi gaeshi"]);
    const sql = vi
      .fn<(parts: TemplateStringsArray, ...params: string[]) => Promise<[]>>()
      .mockResolvedValue([]);
    await searchCoachLibrary(sql as unknown as CaptionSql, input.question, false, find.mock.calls[0][2]);
    expect(JSON.parse(sql.mock.calls[0][1])[0]).toContain('"butterfly sweep"');
    const body = JSON.parse(String(transport.mock.calls[1][1]?.body));
    expect(JSON.parse(body.input[0].content).history).toEqual(input.history);
    expect(body.input[0].content).not.toContain("opaque-id");
    const properties = body.text.format.schema.properties;
    expect(Object.keys(properties)).toEqual(["topic", "points", "cue", "drill"]);
    expect(Object.keys(properties.points.items.properties)).toEqual(["source", "detail"]);

    const raw = JSON.stringify(lesson);
    // The detail string has no closing quote at either cut. Neither
    // response.output_text.done nor response.completed has arrived.
    const start = raw.indexOf("**your");
    const cut = raw.indexOf(" close.");
    upstreamStream.delta(raw.slice(0, start));
    await vi.waitFor(() => expect(updates.mock.lastCall?.[0].lesson?.points[0].detail.trim()).toBe("Keep"));
    upstreamStream.delta(raw.slice(start, cut));
    await vi.waitFor(() =>
      expect(updates).toHaveBeenLastCalledWith({
        sources,
        lesson: {
          topic: lesson.topic,
          points: [{ source: 1, detail: "Keep **your elbow**" }],
          cue: "",
          drill: "",
        },
      }),
    );
    upstreamStream.delta(raw.slice(cut));
    upstreamStream.finish();
    expect(await pending).toEqual({ sources, lesson });
  });

  it("decodes escaped Markdown safely across individual character boundaries", () => {
    const snapshots: Lesson[] = [];
    const push = previewLesson(1, (snapshot) => snapshots.push(snapshot));
    const raw = JSON.stringify({ ...lesson, topic: "A 🥋" }).replace("🥋", "\\ud83e\\udd4b");
    for (let i = 1; i <= raw.length; i++) push(raw.slice(0, i));
    expect(snapshots.at(-1)).toEqual({ ...lesson, topic: "A 🥋" });
    expect(snapshots.some((s) => s.topic === "A" && !s.points.length)).toBe(true);
    expect(snapshots.some((s) => s.points[0]?.detail === "Keep" && !s.cue)).toBe(true);
    expect(snapshots.some((s) => s.cue === "Elbow" && !s.drill)).toBe(true);
    expect(snapshots.some((s) => s.drill === "1. Start")).toBe(true);
    for (const s of snapshots) {
      expect(s.topic).not.toMatch(/[\uD800-\uDFFF]/u);
      if (s.points.length) expect(lesson.points[0].detail.startsWith(s.points[0].detail)).toBe(true);
    }
  });

  it("never publishes a point with an out-of-range source even if its first digit is valid", async () => {
    const service = upstream();
    const pending = requestCoach(input, abort.signal, updates);
    const start = '{"topic":"Defense","points":[{"source":1';
    service.delta(start);
    service.delta('2,"detail":"invented detail"}],"cue":"invented cue","drill":"invented drill"}');
    service.finish();
    expect(await pending).toMatchObject({ sources, notice: expect.any(String) });
    expect(JSON.stringify(updates.mock.calls)).not.toContain("invented");
  });

  it("replaces a draft with the source clips and a notice if the provider never completes", async () => {
    const service = upstream();
    const pending = requestCoach(input, abort.signal, updates);
    service.delta(JSON.stringify(lesson));
    service.finish("response.incomplete");
    const result = await pending;
    expect(result).toMatchObject({ sources, notice: expect.stringMatching(/interrupted/) });
    expect(result.lesson).toBeUndefined();
    expect(updates).toHaveBeenLastCalledWith(result);
  });

  it("propagates cancellation to the active model call", async () => {
    const service = upstream();
    const pending = requestCoach(input, abort.signal, updates);
    service.delta('{"topic":"Opening');
    await vi.waitFor(() => expect(updates.mock.lastCall?.[0].lesson?.topic).toBe("Opening"));
    const upstreamSignal = transport.mock.calls[1][1]?.signal;
    expect(upstreamSignal?.aborted).toBe(false);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(upstreamSignal?.aborted).toBe(true);
    service.finish("response.incomplete");
  });

  it.each(["lesson", "journal"])("keeps non-streaming %s requests compatible", async (action) => {
    const service = upstream();
    const journal = { observations: [{ topic: "Sweep", outcome: "missed" }] };
    service.delta(JSON.stringify(action === "lesson" ? lesson : journal));
    service.finish();
    const body =
      action === "lesson"
        ? { action, provider: "key", question: "Guard retention", context: "", includeNotes: false }
        : { action, provider: "key", notes: "Missed my sweep." };
    const response = await POST(
      new Request("https://example.invalid/api/coach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual(action === "lesson" ? { sources, lesson } : journal);
    if (action === "journal") expect(find).not.toHaveBeenCalled();
  });

  it("preserves the JSON dashboard and library-only flow without consuming model quota", async () => {
    upstream();
    const response = await POST(
      new Request("https://example.invalid/api/coach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "lesson", ...input, provider: "library" }),
      }),
    );
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ sources });
    expect(await requestCoach({ ...input, provider: "library" }, abort.signal, updates)).toEqual({ sources });
    expect(transport).toHaveBeenCalledOnce();
  });
});

describe("coach stream reader", () => {
  const headers = { "content-type": "application/x-ndjson; charset=utf-8" };
  const first = JSON.stringify({ type: "sources", sources }) + "\n";

  it("handles split UTF-8, multiple events in one chunk and a final line without a newline", async () => {
    const raw = encode(
      first +
        JSON.stringify({ type: "progress", lesson }) +
        "\r\n" +
        JSON.stringify({ type: "done", lesson }),
    );
    const split = raw.findIndex((n) => n > 127) + 1;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(raw.slice(0, split));
        controller.enqueue(raw.slice(split));
        controller.close();
      },
    });
    transport.mockResolvedValueOnce(new Response(stream, { headers }));
    expect(await requestCoach(input, abort.signal, updates)).toEqual({ sources, lesson });
    expect(updates).toHaveBeenCalledTimes(3);
    expect(updates).toHaveBeenNthCalledWith(1, { sources });
  });

  it.each(["", "bad json", '{"type":"done"}'])(
    "does not commit a draft on an invalid stream ending %j",
    async (end) => {
      transport.mockResolvedValueOnce(
        new Response(first + JSON.stringify({ type: "progress", lesson }) + "\n" + end, { headers }),
      );
      expect(await requestCoach(input, abort.signal, updates)).toEqual({
        sources,
        notice: expect.stringMatching(/interrupted/),
      });
    },
  );

  it("stops a pending reader without publishing an error or a late update on abort", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encode(first));
      },
      cancel,
    });
    transport.mockResolvedValueOnce(new Response(body, { headers }));
    const request = requestCoach(input, abort.signal, updates);
    await vi.waitFor(() => expect(updates).toHaveBeenCalledOnce());
    abort.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(updates).toHaveBeenCalledOnce();
  });

  it("limits history to the most recent three turns and rejects oversized direct requests", async () => {
    const history = Array.from({ length: 5 }, (_, i) => ({
      question: String(i).repeat(801),
      answer: "a".repeat(3600),
    }));
    transport.mockResolvedValueOnce(Response.json({ sources }));
    await requestCoach({ ...input, history }, abort.signal, updates);
    const posted = JSON.parse(String(transport.mock.calls[0][1]?.body));
    expect(posted.history.map((entry: { question: string }) => entry.question[0])).toEqual(["2", "3", "4"]);
    expect(posted.history[0].question).toHaveLength(800);
    expect(posted.history[0].answer).toHaveLength(3500);
    expect(coachRequest.safeParse(posted).success).toBe(true);
    expect(coachRequest.safeParse({ ...posted, history }).success).toBe(false);
  });
});
