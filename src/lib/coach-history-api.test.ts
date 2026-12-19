import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as list } from "../app/api/coach/chats/route";
import { DELETE, GET, PUT } from "../app/api/coach/chats/[id]/route";
import type { ChatSummary, Exchange } from "./coach-chat";
import { targetId } from "./training";

const auth = vi.hoisted(() => ({ requireAuth: vi.fn(), AuthRequiredError: class extends Error {} }));
const store = vi.hoisted(() => ({
  listChats: vi.fn<typeof import("./coach-store").listChats>(),
  readChat: vi.fn<typeof import("./coach-store").readChat>(),
  appendExchange: vi.fn<typeof import("./coach-store").appendExchange>(),
  deleteChat: vi.fn<typeof import("./coach-store").deleteChat>(),
}));
vi.mock("@/lib/auth-guard", () => auth);
vi.mock("@/lib/coach-store", () => store);

const email = "student@example.invalid";
const id = "d641c3ca-059e-4b81-8405-6b522ec7d8a0";
const previousTurnId = "ef001e7e-491d-4eed-8ebc-ec9954ef846d";
const clip = {
  videoId: "drive-id",
  videoName: "Guard retention",
  path: ["Library", "Instructor", "Guard retention"],
  kind: "transcript" as const,
  snippet: "Frame first.",
  startSeconds: 8.5,
  endSeconds: 30,
  sectionId: null,
};
const lesson = {
  topic: "Guard retention",
  points: [{ source: 1, detail: "Keep the **frame**." }],
  cue: "Frame first.",
  drill: "Reset after each pass.",
};
const turn: Exchange = {
  id: "1ed6ae18-cc1e-48cf-a954-5473f5282bc2",
  provider: "key",
  question: "How can I recover guard?",
  notes: false,
  results: false,
  response: { sources: [clip], lesson },
};
const chat = { id, turns: [turn] };
const summary: ChatSummary = {
  id,
  title: turn.question,
  turnCount: 1,
  lastTurnId: turn.id,
  updatedAt: "2026-12-18T07:10:00.000Z",
};
const append = { previousTurnId, turn };
const remove = { lastTurnId: turn.id };

beforeEach(() => {
  vi.resetAllMocks();
  auth.requireAuth.mockResolvedValue({ user: { email } });
  store.listChats.mockResolvedValue([summary]);
  store.readChat.mockResolvedValue(chat);
  store.appendExchange.mockResolvedValue("saved");
  store.deleteChat.mockResolvedValue("deleted");
});

// Exercise the real route boundary with in-memory Web Requests. No server or database.
function call(
  method: "GET" | "PUT" | "DELETE",
  payload?: unknown,
  chatId = id,
  contentType: string | null = "application/json; charset=utf-8",
) {
  const request = new Request("https://example.invalid/api/coach/chats/" + chatId, {
    method,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  if (contentType && method !== "GET") request.headers.set("Content-Type", contentType);
  else request.headers.delete("Content-Type");
  return { GET, PUT, DELETE }[method](request, { params: Promise.resolve({ id: chatId }) });
}

function check(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
}

function expectNoStorage() {
  for (const operation of Object.values(store)) expect(operation).not.toHaveBeenCalled();
}

describe("Coach chat history", () => {
  it("lists only summaries and looks up the transcript under the authenticated owner", async () => {
    const sidebar = await list();
    check(sidebar, 200);
    expect(await sidebar.json()).toEqual({ chats: [summary] });
    expect(store.listChats).toHaveBeenCalledWith(email);
    expect(store.readChat).not.toHaveBeenCalled();

    const detail = await call("GET");
    check(detail, 200);
    expect(await detail.json()).toEqual({ chat });
    expect(store.readChat).toHaveBeenCalledWith(email, id);
  });

  it("reports an absent or inaccessible transcript as missing", async () => {
    store.readChat.mockResolvedValueOnce(null);
    check(await call("GET"), 404);
  });

  it("creates and appends turns with the supplied parent and explicit note consent", async () => {
    const first = await call("PUT", { previousTurnId: null, turn });
    check(first, 204);
    expect(await first.text()).toBe("");
    expect(store.appendExchange).toHaveBeenCalledWith(email, id, null, turn);

    const followUp = {
      ...turn,
      id: previousTurnId,
      notes: true,
      response: { sources: [{ ...clip, kind: "note" }], lesson },
    };
    check(await call("PUT", { previousTurnId: turn.id, turn: followUp }), 204);
    expect(store.appendExchange).toHaveBeenLastCalledWith(email, id, turn.id, followUp);
  });

  it("requires the last known turn when deleting a chat", async () => {
    const result = await call("DELETE", remove);
    check(result, 204);
    expect(await result.text()).toBe("");
    expect(store.deleteChat).toHaveBeenCalledWith(email, id, turn.id);
  });

  it("saves a library-only result without requiring an AI answer", async () => {
    const libraryTurn = { ...turn, provider: "library", response: { sources: [clip] } };
    check(await call("PUT", { previousTurnId, turn: libraryTurn }), 204);
    expect(store.appendExchange).toHaveBeenCalledWith(email, id, previousTurnId, libraryTurn);
  });

  it.each([
    ["conflict", 409],
    ["missing", 404],
  ] as const)("preserves %s on both mutations", async (result, status) => {
    store.appendExchange.mockResolvedValueOnce(result);
    store.deleteChat.mockResolvedValueOnce(result);
    check(await call("PUT", append), status);
    check(await call("DELETE", remove), status);
  });

  const routes = [
    { name: "list", run: () => list(), operation: store.listChats },
    { name: "read", run: () => call("GET"), operation: store.readChat },
    { name: "append", run: () => call("PUT", append), operation: store.appendExchange },
    { name: "delete", run: () => call("DELETE", remove), operation: store.deleteChat },
  ];
  it.each(routes)("requires authentication before $name accesses storage", async ({ run }) => {
    auth.requireAuth.mockRejectedValueOnce(new auth.AuthRequiredError());
    check(await run(), 401);
    expectNoStorage();
  });

  it("does not query an owner's chats without a session email", async () => {
    auth.requireAuth.mockResolvedValueOnce(null).mockResolvedValueOnce({ user: {} });
    check(await list(), 401);
    check(await call("GET"), 401);
    expectNoStorage();
  });

  it.each(routes)("sanitizes storage errors during $name", async ({ run, operation }) => {
    operation.mockRejectedValueOnce(
      new Error("SELECT private_text FROM training_items WHERE email = " + email),
    );
    const result = await run();
    check(result, 503);
    const body = await result.json();
    expect(body).toEqual({ error: expect.any(String) });
    expect(body.error).not.toMatch(/SELECT|private_text|training_items|student@example|Frame first/i);
  });
});

describe("Coach chat validation", () => {
  it("rejects invalid chat IDs on every detail route", async () => {
    check(await call("GET", undefined, "unknown"), 400);
    check(await call("PUT", append, "unknown"), 400);
    check(await call("DELETE", remove, "unknown"), 400);
    expectNoStorage();
  });

  it("keeps the training target ID reserved even when uppercased", async () => {
    check(await call("PUT", append, targetId.toUpperCase()), 400);
    check(await call("DELETE", remove, targetId), 400);
    expectNoStorage();
  });

  it("enforces both the declared and actual body size in bytes", async () => {
    const request = new Request("https://example.invalid/api/coach/chats/" + id, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "Content-Length": String(256 * 1024 + 1) },
      body: JSON.stringify(append),
    });
    check(await PUT(request, { params: Promise.resolve({ id }) }), 413);
    expect(request.bodyUsed).toBe(false);
    const oversized = { ...append, turn: { ...turn, question: "🥋".repeat(65536) } };
    check(await call("PUT", oversized), 413);
    expectNoStorage();
  });

  it.each(["PUT", "DELETE"] as const)("requires a JSON body on %s", async (method) => {
    const payload = method === "PUT" ? append : remove;
    check(await call(method, payload, id, null), 415);
    check(await call(method, payload, id, "text/plain"), 415);
    check(await call(method, payload, id, "application/jsonp"), 415);
    check(await call(method, "{broken"), 400);
    expectNoStorage();
  });

  it.each([
    ["no parent specified", { turn }],
    ["bad parent ID", { ...append, previousTurnId: "invalid" }],
    ["bad turn ID", { ...append, turn: { ...turn, id: "invalid" } }],
    ["caller-supplied owner", { ...append, owner: "other@example.invalid" }],
    ["unknown turn field", { ...append, turn: { ...turn, extra: true } }],
    ["unknown response field", { ...append, turn: { ...turn, response: { ...turn.response, draft: true } } }],
    [
      "unknown clip field",
      { ...append, turn: { ...turn, response: { sources: [{ ...clip, extra: true }] } } },
    ],
    [
      "note without consent",
      { ...append, turn: { ...turn, response: { sources: [{ ...clip, kind: "note" }] } } },
    ],
  ])("rejects %s before saving", async (_, payload) => {
    check(await call("PUT", payload), 400);
    expectNoStorage();
  });

  it.each([0, 2])("rejects a lesson citing nonexistent clip %i", async (source) => {
    const response = { sources: [clip], lesson: { ...lesson, points: [{ source, detail: "Unsupported" }] } };
    check(await call("PUT", { ...append, turn: { ...turn, response } }), 400);
    expectNoStorage();
  });

  it("rejects missing, invalid, or extended delete conditions", async () => {
    for (const value of [{}, { lastTurnId: null }, { lastTurnId: "invalid" }, { ...remove, force: true }]) {
      check(await call("DELETE", value), 400);
    }
    expectNoStorage();
  });
});
