import {
  coachFrame,
  coachResponse,
  groundedLesson,
  recentTurns,
  type CoachResponse,
  type CoachTurn,
} from "./coach";

type CoachInput = {
  provider: string;
  question: string;
  includeNotes: boolean;
  context: string;
  history: CoachTurn[];
};

const interrupted = "The response was interrupted. Try again.";

/** A draft is display-only. Only the final, grounded result belongs in chat history or a mat target. */
export async function requestCoach(
  input: CoachInput,
  signal: AbortSignal,
  onUpdate: (data: CoachResponse) => void,
): Promise<CoachResponse> {
  signal.throwIfAborted();
  const response = await fetch("/api/coach", {
    method: "POST",
    credentials: "same-origin",
    signal,
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson, application/json" },
    body: JSON.stringify({ ...input, history: recentTurns(input.history), action: "lesson", stream: true }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    signal.throwIfAborted();
    throw new Error(typeof error?.error === "string" ? error.error : "Couldn’t load the coach. Try again.");
  }

  function publish(data: CoachResponse) {
    signal.throwIfAborted();
    onUpdate(data);
    return data;
  }

  function finish(data: CoachResponse) {
    if (data.lesson && !groundedLesson(data.lesson, data.sources)) {
      return publish({ sources: data.sources, notice: interrupted });
    }
    return publish(data);
  }

  // Library-only requests, empty searches and older servers return one JSON result.
  if (!response.headers.get("content-type")?.includes("application/x-ndjson")) {
    const parsed = coachResponse.safeParse(await response.json().catch(() => null));
    signal.throwIfAborted();
    if (!parsed.success) throw new Error(interrupted);
    return finish(parsed.data);
  }

  if (!response.body) throw new Error(interrupted);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let sources: CoachResponse["sources"] | undefined;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      const lines = (pending + decoder.decode(value, { stream: !done })).split("\n");
      pending = done ? "" : lines.pop()!;
      if (pending.length > 256_000) throw new Error(interrupted);
      for (const line of lines) {
        if (!line.trim()) continue;
        const frame = coachFrame.parse(JSON.parse(line));
        if (frame.type === "sources" && !sources) {
          sources = frame.sources;
          publish({ sources });
        } else if (frame.type === "progress" && sources) {
          if (frame.lesson.points.some(({ source }) => !sources?.[source - 1])) throw new Error(interrupted);
          publish({ sources, lesson: frame.lesson });
        } else if (frame.type === "done" && sources && (frame.lesson || frame.notice)) {
          return finish({ sources, lesson: frame.lesson, notice: frame.notice });
        } else {
          throw new Error(interrupted);
        }
      }
      if (done) throw new Error(interrupted);
    }
  } catch {
    signal.throwIfAborted();
    // Never leave a truncated or unverified draft looking like a complete answer.
    if (sources) return publish({ sources, notice: interrupted });
    throw new Error(interrupted);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
