import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";

const loopback = "127.0.0.1";
const callback = "/auth/callback";
const authorization = "https://auth.openai.com/api/accounts/authorize";
const signInTimeout = 10 * 60_000;
const finishTimeout = 90_000;

type SignIn<T> = {
  url: string;
  complete: (params: URLSearchParams) => Promise<T>;
};

function page(response: ServerResponse, status: number, title: string, content: string) {
  const nonce = randomBytes(18).toString("base64url");
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": [
      "default-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self' https://auth.openai.com",
      `style-src 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
    ].join("; "),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(`<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · BJJ Notes</title>
    <style nonce="${nonce}">
      :root { color-scheme: light dark; font: 16px/1.55 system-ui,sans-serif }
      body { min-height: 95vh; margin: 0; display: grid; place-items: center }
      main { max-width: 28rem; padding: 1.5rem; overflow-wrap: anywhere }
      h1 { margin: .4rem 0; font-size: 1.55rem; letter-spacing: -.03em }
      p { margin: 1rem 0 } small { opacity: .75 } strong { font-weight: 650 }
      form { display: flex; gap: .7rem; flex-wrap: wrap; margin-top: 1.6rem }
      button { font: inherit; font-weight: 600; background: CanvasText; color: Canvas;
        cursor: pointer; border: 0; border-radius: .6rem; padding: .65rem 1rem }
      button + button { background: transparent; color: CanvasText }
    </style>
    <script nonce="${nonce}">if (location.search) history.replaceState(null, "", "/")</script>
    </head><body><main><small>BJJ Notes · Coach</small><h1>${title}</h1>${content}</main></body></html>`);
}

// The browser launcher only sees a local path. Never pass a provider URL in
// process arguments or echo it in diagnostics, even on a headless machine.
function openPage(start: string, failed: () => void) {
  const [command, ...args] =
    process.platform === "darwin"
      ? ["/usr/bin/open", start]
      : process.platform === "win32"
        ? ["rundll32.exe", "url.dll,FileProtocolHandler", start]
        : ["xdg-open", start];
  const child = spawn(command, args, { shell: false, stdio: "ignore" });
  child.once("error", failed);
  child.once("exit", (code) => {
    if (code !== 0) failed();
  });
  child.unref();
}

function expectedState(url: string, origin: string) {
  const target = new URL(url);
  const params = target.searchParams;
  const [state, extra] = params.getAll("state");
  if (
    target.href !== url ||
    target.origin + target.pathname !== authorization ||
    target.username ||
    target.password ||
    target.hash ||
    extra !== undefined ||
    !state ||
    !/^[a-zA-Z0-9_-]{43}$/.test(state) ||
    params.getAll("redirect_uri").length !== 1 ||
    params.get("redirect_uri") !== origin + callback
  ) {
    throw new Error("Invalid sign-in request.");
  }
  return Buffer.from(state);
}

/** The CLI is the only caller. No network or browser activity at import time. */
export async function authorizeInBrowser<T>(
  destination: string,
  prepare: (origin: string) => SignIn<T>,
  signal?: AbortSignal,
): Promise<T> {
  const disconnected = "Server connection closed during sign-in.";
  if (signal?.aborted) throw new Error(disconnected);
  // Accept SSH aliases and user@host. No commands, credentials, paths or markup.
  if (!/^(?:\w[\w.-]*@)?[A-Za-z0-9][\w.-]*$/.test(destination) || destination.length > 320) {
    throw new Error("Enter an SSH host or alias for your BJJ Notes server.");
  }
  const start = "/start/" + randomBytes(24).toString("base64url");
  const cancel = start + "/cancel";
  return new Promise<T>((resolve, reject) => {
    let phase: "start" | "pending" | "finishing" | "closed" = "start";
    let origin: string;
    let flow: SignIn<T>;
    let state: Buffer;
    let deadline = Date.now() + signInTimeout;
    let timer: ReturnType<typeof setTimeout>;

    function abort() {
      fail(disconnected, true);
    }
    function closed() {
      return phase === "closed";
    }
    function close() {
      phase = "closed";
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      server.close();
    }
    function fail(reason: string, force = false) {
      if (phase === "closed") return;
      close();
      if (force) server.closeAllConnections();
      reject(new Error(reason));
    }
    function expire() {
      fail(
        phase === "finishing"
          ? "Connection timed out. Check the status on your BJJ Notes server."
          : "Sign-in expired. Run the connection command again.",
        true,
      );
    }

    const server = createServer(async (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("Connection", "close");
      const denied = () =>
        page(response, 400, "Unexpected request", "<p>Return to the original sign-in tab.</p>");
      if (!origin || request.headers.host !== origin.slice("http://".length) || phase === "closed")
        return denied();
      if (Date.now() >= deadline) return expire();

      const path = request.url ?? "";
      if (phase === "start" && request.method === "GET" && path === start) {
        // Send Origin on the same-origin form POST, but never to the provider.
        response.setHeader("Referrer-Policy", "same-origin");
        return page(
          response,
          200,
          "Connect ChatGPT to BJJ Notes?",
          `
          <p>Your BJJ Notes VPS at <strong>${destination}</strong> will receive and store OpenAI access
          and refresh tokens. These let the coach use your ChatGPT plan even after you close this browser.</p>
          <p>Coaching requests count toward your plan usage. The coach sends your questions
          and relevant library excerpts to OpenAI.</p>
          <p><strong>Continue only if this is your personal server and you trust its administrators.</strong></p>
          <form method="post" action="${start}">
            <button type="submit">Continue with ChatGPT</button>
            <button type="submit" formaction="${cancel}">Cancel</button>
          </form>`,
        );
      }
      if (phase === "start" && request.method === "POST" && request.headers.origin === origin) {
        if (path === cancel) {
          page(response, 200, "Cancelled", "<p>You can close this tab.</p>");
          return fail("Sign-in cancelled.");
        }
        if (path !== start) return denied();
        phase = "pending";
        response.writeHead(303, { Location: flow.url });
        return response.end();
      }

      if (phase !== "pending" || request.method !== "GET" || !path.startsWith(callback + "?"))
        return denied();
      const params = new URLSearchParams(path.slice(callback.length + 1));
      const supplied = Buffer.from(params.get("state") ?? "");
      if (
        params.getAll("state").length !== 1 ||
        supplied.length !== state.length ||
        !timingSafeEqual(supplied, state)
      )
        return denied();
      if (
        params.has("error") ||
        params.getAll("code").length !== 1 ||
        !params.get("code") ||
        params.getAll("client_id").length > 1
      ) {
        page(response, 400, "Sign-in incomplete", "<p>You can close this tab and try again.</p>");
        return fail("ChatGPT sign-in was cancelled or incomplete.");
      }
      // Claim before awaiting any I/O. An expired or replayed callback must
      // never exchange an authorization code or transfer credentials twice.
      phase = "finishing";
      clearTimeout(timer);
      deadline = Date.now() + finishTimeout;
      timer = setTimeout(expire, finishTimeout);
      try {
        const result = await flow.complete(params);
        if (closed()) return;
        if (!response.destroyed)
          page(
            response,
            200,
            "Connected",
            "<p>Return to BJJ Notes to use your coach. You can close this tab.</p>",
          );
        close();
        resolve(result);
      } catch {
        if (!closed() && !response.destroyed)
          page(response, 502, "Connection failed", "<p>Check your BJJ Notes server and try again.</p>");
        fail("Couldn’t finish sign-in. Check your BJJ Notes server and try again.");
      }
    });
    timer = setTimeout(expire, signInTimeout);
    signal?.addEventListener("abort", abort, { once: true });
    server.once("error", () => fail("Couldn’t start local sign-in.", true));
    server.listen(0, loopback, () => {
      if (closed()) return;
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error();
        origin = `http://${loopback}:${address.port}`;
        flow = prepare(origin);
        if (closed()) return;
        state = expectedState(flow.url, origin);
        console.info(
          "Confirm your BJJ Notes server in the browser, then sign in with ChatGPT. Keep this terminal open.",
        );
        openPage(origin + start, () => {
          if (phase === "start") fail("Couldn’t open a browser. Run the command on your desktop.", true);
        });
      } catch {
        fail("Couldn’t prepare local ChatGPT sign-in.", true);
      }
    });
  });
}
