import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coachRequest, type Lesson } from "./coach";
import { getPlanToken } from "./coach-auth";
import { credentials, describeFailure, extractSession, ProviderError, teach } from "./coach-provider";
import type { CoachSource } from "./coach-search";

vi.mock("./coach-auth", () => ({ getPlanToken: vi.fn() }));

const request = vi.fn<typeof fetch>();
const account = "b840b303-15ff-41c9-885c-cfc0ccbea40e";
const access = { key: "test-private-key", model: "test-model" };
let signal: AbortSignal;
const sources: CoachSource[] = [
  {
    videoId: "private-drive-video", videoName: "Guard Retention.mp4",
    path: ["private-folder", "Instructor", "Guard", "Guard Retention.mp4"],
    startSeconds: 82.5, endSeconds: 127.5, sectionId: "private-section",
    kind: "transcript", snippet: "Keep your elbow close.",
  },
  {
    videoId: "private-drive-note", videoName: "Guard Recovery.mp4",
    path: ["private-folder", "Coach", "Guard Recovery.mp4"],
    startSeconds: 0, endSeconds: null, sectionId: null,
    kind: "note", snippet: "My coach reminded me to reset.",
  },
];
const question = "How do I keep my guard?";
const lesson: Lesson = {
  topic: "Guard retention", cue: "Elbow close", drill: "Start in open guard, reset after each pass.",
  points: [{ detail: "Keep the elbow close.", source: 1 }, { detail: "Reset.", source: 2 }],
};

beforeEach(() => {
  // Exercise SDK request serialization and streaming without using a real account or transport.
  signal = new AbortController().signal;
  vi.stubGlobal("fetch", request.mockReset().mockRejectedValue(new Error("Unexpected fetch")));
  vi.mocked(getPlanToken).mockReset().mockResolvedValue("test-plan-token");
  for (const name of ["OPENAI_API_KEY", "OPENAI_MODEL", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID",
    "OPENAI_CUSTOM_HEADERS", "OPENAI_ADMIN_KEY", "OPENAI_WEBHOOK_SECRET"]) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stream(value: unknown, terminal: string | null = "response.completed") {
  const json = JSON.stringify(value);
  const parts = [json.slice(0, 11), json.slice(11)];
  function event(type: string, data = {}) {
    return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  }
  const output = parts.map((delta) => event("response.output_text.delta", { delta })).join("") +
    event("response.output_text.done", { text: json }) + (terminal ? event(terminal) : "") + "data: [DONE]\n\n";
  request.mockResolvedValueOnce(new Response(output, { headers: { "content-type": "text/event-stream" } }));
}

function sentInput(schemaName: string) {
  expect(request).toHaveBeenCalledOnce();
  const [url, options] = request.mock.calls[0];
  expect(String(url)).toBe("https://api.openai.com/v1/responses");
  expect(new Headers(options?.headers).get("authorization")).toBe("Bearer " + access.key);
  const raw = String(options?.body);
  expect(raw).not.toMatch(/private-(key|drive|section|folder)|test-plan-token/);
  const body = JSON.parse(raw);
  expect(body).toMatchObject({
    model: access.model, stream: true, store: false,
    text: { format: { type: "json_schema", strict: true, name: schemaName } },
    input: [{ role: "user", content: expect.any(String) }],
  });
  return JSON.parse(body.input[0].content);
}

describe("coach credentials", () => {
  it("never contacts a plan for library-only search or a missing API key", async () => {
    await expect(credentials("library")).rejects.toThrow(ProviderError);
    await expect(credentials("key")).rejects.toThrow(ProviderError);
    expect(getPlanToken).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("uses a configured key and model with no plan lookup", async () => {
    vi.stubEnv("OPENAI_API_KEY", `  ${access.key}  `);
    vi.stubEnv("OPENAI_MODEL", access.model);
    expect(await credentials("key")).toEqual(access);
    expect(getPlanToken).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([["preferred", "preferred"], ["hidden", "first"]])("selects only visible plan models for %s", async (model, selected) => {
    vi.stubEnv("OPENAI_API_KEY", access.key);
    vi.stubEnv("OPENAI_MODEL", model);
    request.mockResolvedValueOnce(Response.json({ models: [
      { slug: "hidden", visibility: "hide" }, { slug: "first", visibility: "list" },
      { slug: "preferred", visibility: "list" },
    ] }));
    expect(await credentials(account)).toEqual({ key: "test-plan-token", model: selected });
    expect(getPlanToken).toHaveBeenCalledWith(account);
    expect(request).toHaveBeenCalledWith("https://api.openai.com/v1/models", expect.objectContaining({
      headers: { Authorization: "Bearer test-plan-token" }, cache: "no-store", redirect: "error",
    }));
  });

  it("does not fall back to API billing or expose provider errors when plan lookup fails", async () => {
    vi.stubEnv("OPENAI_API_KEY", access.key);
    request.mockResolvedValueOnce(new Response("sensitive provider error", { status: 401 }));
    await expect(credentials(account)).rejects.toThrow(/^Couldn’t access ChatGPT models.*Coach\.$/);
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("coach structured responses", () => {
  it("accepts multiple deltas only as a completed lesson and sends numbered excerpts without Drive or section IDs", async () => {
    stream(lesson);
    expect(await teach(access, question, "No-gi", sources, signal)).toEqual(lesson);
    expect(sentInput("library_lesson")).toEqual({
      question, context: "No-gi", evidence: [
        { source: 1, title: sources[0].videoName, course: "Instructor / Guard", kind: "transcript", excerpt: sources[0].snippet },
        { source: 2, title: sources[1].videoName, course: "Coach", kind: "note", excerpt: sources[1].snippet },
      ],
    });
  });

  it.each([-1, 0, 3])("withholds the entire lesson when one citation points to source %i", async (source) => {
    stream({ ...lesson, points: [lesson.points[0], { detail: "Unsupported", source }] });
    expect(await teach(access, question, "", sources, signal)).toBeUndefined();
  });

  it("withholds an unsupported lesson when no evidence is cited", async () => {
    stream({ ...lesson, points: [] });
    expect(await teach(access, question, "", sources, signal)).toBeUndefined();
  });

  it("sends just the supplied journal text and parses distinct outcomes", async () => {
    const notes = "I hit the sweep but missed the pass.";
    const output = { observations: [{ topic: "Sweep", outcome: "hit" }, { topic: "Pass", outcome: "missed" }] };
    stream(output);
    expect(await extractSession(access, notes, signal)).toEqual(output);
    expect(sentInput("training_outcomes")).toEqual({ notes });
  });

  it.each([null, "response.incomplete", "response.failed"])("rejects otherwise valid output ending in %s", async (terminal) => {
    stream({ observations: [] }, terminal);
    await expect(extractSession(access, "test", signal)).rejects.toThrow(ProviderError);
  });

  it("rejects model-generated database identifiers in a journal observation", async () => {
    stream({ observations: [{ topic: "Sweep", outcome: "hit", entryId: account }] });
    await expect(extractSession(access, "test", signal)).rejects.toThrow();
  });

  it.each([401, 429, 500])("keeps the provider's raw %i response out of user-facing errors", async (status) => {
    request.mockResolvedValueOnce(Response.json({ error: { message: "sensitive journal data" } }, { status }));
    const result = extractSession(access, "test", signal);
    await expect(result).rejects.toThrow();
    const message = await result.catch(describeFailure);
    expect(message).toMatch(status === 401 ? /declined/i : status === 429 ? /limit/i : /reliable/i);
    expect(message).not.toContain("sensitive");
    expect(request).toHaveBeenCalledOnce();
  });
});

it("only accepts a known provider type and rejects client-supplied lesson evidence", () => {
  const input = { action: "lesson", question, context: "", includeNotes: false };
  for (const provider of ["key", "library", account]) expect(coachRequest.parse({ ...input, provider }).provider).toBe(provider);
  expect(coachRequest.safeParse({ ...input, provider: access.key }).success).toBe(false);
  expect(coachRequest.safeParse({ ...input, provider: "key", evidence: sources }).success).toBe(false);
});
