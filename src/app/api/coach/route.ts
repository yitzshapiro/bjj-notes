import { NextResponse } from "next/server";
import { requireAuth, AuthRequiredError } from "@/lib/auth-guard";
import { coachRequest, historyHints, type CoachFrame, type Lesson } from "@/lib/coach";
import { credentials, describeFailure, extractSession, teach } from "@/lib/coach-provider";
import { findCoachSources } from "@/lib/coach-search";

export const maxDuration = 90;
const headers = { "Cache-Control": "private, no-store" };
export async function POST(request: Request) {
  try {
    await requireAuth();
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      return new NextResponse(null, { status: 415 });
    const parsed = coachRequest.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return NextResponse.json({ error: "Check the text length and connection." }, { status: 400 });
    const input = parsed.data;
    if (input.action === "journal") {
      try {
        return NextResponse.json(
          await extractSession(await credentials(input.provider), input.notes, request.signal),
          { headers },
        );
      } catch (e) {
        return NextResponse.json({ error: describeFailure(e) }, { status: 502 });
      }
    }
    const sources = await findCoachSources(input.question, input.includeNotes, historyHints(input.history));
    if (!sources.length || input.provider === "library") return NextResponse.json({ sources }, { headers });
    const answer = async (signal: AbortSignal, onProgress?: (lesson: Lesson) => void) => {
      try {
        signal.throwIfAborted();
        const lesson = await teach(
          await credentials(input.provider),
          input.question,
          input.context,
          sources,
          signal,
          input.history,
          onProgress,
        );
        return lesson
          ? { lesson }
          : { notice: "These clips may be relevant, but there wasn’t enough evidence for a lesson." };
      } catch (e) {
        return { notice: describeFailure(e) };
      }
    };
    if (!input.stream) return NextResponse.json({ sources, ...(await answer(request.signal)) }, { headers });

    const cancel = new AbortController();
    const signal = AbortSignal.any([request.signal, cancel.signal]);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (frame: CoachFrame) => {
          if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
        };
        send({ type: "sources", sources });
        const result = await answer(signal, (lesson) => send({ type: "progress", lesson }));
        send({ type: "done", ...result });
        if (!cancel.signal.aborted) controller.close();
      },
      cancel(reason) {
        cancel.abort(reason);
      },
    });
    return new Response(body, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "private, no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    const unauthorized = e instanceof AuthRequiredError;
    return NextResponse.json(
      {
        error: unauthorized
          ? "Sign in again."
          : "Library search is unavailable. Check the database and caption index.",
      },
      { status: unauthorized ? 401 : 503 },
    );
  }
}
