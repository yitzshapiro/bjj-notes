import { z } from "zod";
import { AuthRequiredError, requireAuth } from "@/lib/auth-guard";
import { coachProvider, coachResponse, groundedLesson } from "./coach";
import { clipSchema, targetId } from "./training";

const headers = { "Cache-Control": "private, no-store" };
const maxBytes = 256 * 1024;
const chatId = z
  .uuid()
  .toLowerCase()
  .refine((value) => value !== targetId);

const source = coachResponse.shape.sources.element.strict().extend({
  videoId: clipSchema.shape.videoId,
  endSeconds: z.number().nonnegative().nullable(),
  sectionId: clipSchema.shape.sectionId,
});
const exchange = z
  .strictObject({
    id: z.uuid().toLowerCase(),
    question: z.string().trim().min(2).max(800),
    provider: coachProvider,
    notes: z.boolean(),
    results: z.boolean(),
    response: coachResponse.strict().extend({ sources: z.array(source).max(8) }),
  })
  .refine(
    ({ response: { sources, lesson }, notes }) =>
      (notes || !sources.some((s) => s.kind === "note")) && (!lesson || !!groundedLesson(lesson, sources)),
  );

export const appendBody = z.strictObject({
  previousTurnId: z.uuid().toLowerCase().nullable(),
  turn: exchange,
});
export const deleteBody = z.strictObject({ lastTurnId: z.uuid().toLowerCase() });
export type ChatRoute = { params: Promise<{ id: string }> };

export function reply(body: object, status = 200) {
  return Response.json(body, { status, headers });
}

export function writeResult(status: "saved" | "deleted" | "conflict" | "missing") {
  if (status === "conflict")
    return reply(
      { error: "This chat changed on another device. Reopen it to see the latest messages." },
      409,
    );
  if (status === "missing") return reply({ error: "This chat no longer exists." }, 404);
  return new Response(null, { status: 204, headers });
}

export async function signedIn(action: (email: string) => Promise<Response>) {
  try {
    const session = await requireAuth();
    const email = session?.user?.email;
    if (!email) throw new AuthRequiredError();
    return await action(email);
  } catch (error) {
    if (error instanceof AuthRequiredError) return reply({ error: "Sign in again to access chats." }, 401);
    // Database errors may contain private conversation text in query parameters.
    return reply({ error: "Chat history is unavailable. Try again." }, 503);
  }
}

export function withChat(route: ChatRoute, action: (email: string, id: string) => Promise<Response>) {
  return signedIn(async (email) => {
    const id = chatId.safeParse((await route.params).id);
    if (!id.success) return reply({ error: "Invalid chat ID." }, 400);
    return action(email, id.data);
  });
}

export async function readBody<T>(request: Request, schema: z.ZodType<T>) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return reply({ error: "Expected a JSON request." }, 415);
  if (Number(request.headers.get("content-length")) > maxBytes)
    return reply({ error: "Message too large." }, 413);
  const body = await request.text();
  if (Buffer.byteLength(body) > maxBytes) return reply({ error: "Message too large." }, 413);
  try {
    const result = schema.safeParse(JSON.parse(body));
    if (result.success) return result.data;
  } catch {
    // Never echo the invalid JSON or its contents.
  }
  return reply({ error: "Invalid chat data." }, 400);
}
