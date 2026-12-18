import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeInBrowser } from "./coach-loopback";

// Neither the OS launcher nor the HTTP listener is real in these tests.
const mocks = vi.hoisted(() => ({ createServer: vi.fn(), spawn: vi.fn() }));
vi.mock("node:http", () => ({ createServer: mocks.createServer }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));

const host = "127.0.0.1:49210";
const origin = "http://" + host;
const state = "X".repeat(43);
const authorize =
  "https://auth.openai.com/api/accounts/authorize?" +
  new URLSearchParams({
    state,
    redirect_uri: origin + "/auth/callback",
  });
const callback = "/auth/callback?state=" + state + "&code=sample-code&client_id=sample-client";
const headers = { host, origin };

class ResponseStub {
  status = 0;
  body = "";
  headers: Record<string, string> = {};
  setHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  writeHead(status: number, extra: Record<string, string>) {
    this.status = status;
    Object.assign(this.headers, extra);
  }
  end(body = "") {
    this.body = body;
  }
}

type Request = { method: string; url: string; headers: Record<string, string> };
let receive: (req: Request, res: ResponseStub) => Promise<unknown>;
const listen = vi.fn((_port: number, _host: string, ready: () => void) => ready());
const close = vi.fn();
const closeAllConnections = vi.fn();
const opener = Object.assign(new EventEmitter(), { unref: vi.fn() });
const prepare = vi.fn();
const complete = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  mocks.createServer.mockImplementation((listener) => {
    receive = listener;
    return Object.assign(new EventEmitter(), {
      listen,
      address: () => ({ port: 49210 }),
      close,
      closeAllConnections,
    });
  });
  listen.mockImplementation((_port, _host, ready) => ready());
  mocks.spawn.mockReturnValue(opener);
  complete.mockResolvedValue("success");
  prepare.mockReturnValue({ url: authorize, complete });
});

afterEach(() => {
  opener.removeAllListeners();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function startPath() {
  const args: string[] = mocks.spawn.mock.calls.at(-1)![1];
  return new URL(args[args.length - 1]).pathname;
}

async function request(method: string, url: string, requestHeaders: Record<string, string> = { host }) {
  const response = new ResponseStub();
  await receive({ method, url, headers: requestHeaders }, response);
  return response;
}

describe("BJJ Notes coach loopback", () => {
  it("launches only a local consent page and exchanges once after same-origin consent", async () => {
    const result = authorizeInBrowser("me@my-vps", prepare);
    expect(listen).toHaveBeenCalledWith(0, "127.0.0.1", expect.any(Function));
    expect(prepare).toHaveBeenCalledWith(origin);
    const path = startPath();
    expect(path).toMatch(/^\/start\/[a-zA-Z0-9_-]{32}$/);
    expect(mocks.spawn.mock.calls[0][1]).toContain(origin + path);
    expect(JSON.stringify(mocks.spawn.mock.calls)).not.toContain(state);
    const page = await request("GET", path);
    expect(page.status).toBe(200);
    expect(page.headers["Cache-Control"]).toBe("no-store");
    expect(page.headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(page.body).toContain("me@my-vps");
    expect(page.body).toContain("Continue with ChatGPT");
    expect(page.body).not.toContain(state);
    expect((await request("GET", callback)).status).toBe(400);
    expect((await request("POST", path, { host, origin: "https://unrelated.invalid" })).status).toBe(400);
    const redirect = await request("POST", path, headers);
    expect(redirect.status).toBe(303);
    expect(redirect.headers.Location).toBe(authorize);
    expect(redirect.headers["Referrer-Policy"]).toBe("no-referrer");
    expect((await request("POST", path, headers)).status).toBe(400);
    const success = await request("GET", callback);
    expect(success.status).toBe(200);
    await expect(result).resolves.toBe("success");
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0][0].get("code")).toBe("sample-code");
    expect(close).toHaveBeenCalledOnce();
    expect(success.body).not.toContain("sample-code");
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toMatch(/https?:|sample-code|X{43}/);
  });

  it("ignores wrong hosts, paths, methods, stale state, duplicates and in-flight replays", async () => {
    let finish!: () => void;
    complete.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const result = authorizeInBrowser("vps", prepare);
    await request("POST", startPath(), headers);
    expect((await request("GET", callback, { host: "localhost:49210" })).status).toBe(400);
    expect((await request("GET", "/unrelated" + callback)).status).toBe(400);
    expect((await request("POST", callback, headers)).status).toBe(400);
    expect((await request("GET", callback.replace(state, "Y".repeat(43)))).status).toBe(400);
    expect((await request("GET", callback + "&state=" + state)).status).toBe(400);
    expect(complete).not.toHaveBeenCalled();
    const transfer = request("GET", callback);
    expect((await request("GET", callback)).status).toBe(400);
    expect(complete).toHaveBeenCalledOnce();
    finish();
    await transfer;
    await result;
  });

  it("closes on cancellation without opening the provider", async () => {
    const result = authorizeInBrowser("vps", prepare);
    await request("POST", startPath() + "/cancel", headers);
    await expect(result).rejects.toThrow(/cancelled/);
    expect(complete).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("sanitizes denial and exchange errors", async () => {
    const result = authorizeInBrowser("vps", prepare);
    await request("POST", startPath(), headers);
    const denial = await request("GET", callback + "&error=private-reason");
    expect(denial.body).not.toContain("private-reason");
    await expect(result).rejects.toThrow(/cancelled or incomplete/);
    expect(complete).not.toHaveBeenCalled();

    complete.mockRejectedValueOnce(new Error("sample-code"));
    const retry = authorizeInBrowser("vps", prepare);
    await request("POST", startPath(), headers);
    const failure = await request("GET", callback);
    expect(failure.status).toBe(502);
    expect(failure.body).not.toContain("sample-code");
    await expect(retry).rejects.toThrow(/Couldn’t finish sign-in/);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("expires after ten minutes and does not exchange a late code", async () => {
    const result = authorizeInBrowser("vps", prepare);
    await request("POST", startPath(), headers);
    vi.advanceTimersByTime(600_000);
    await expect(result).rejects.toThrow(/expired/);
    expect(closeAllConnections).toHaveBeenCalledOnce();
    expect((await request("GET", callback)).status).toBe(400);
    expect(complete).not.toHaveBeenCalled();
  });

  it("bounds transfer time separately after a late but valid sign-in", async () => {
    const result = authorizeInBrowser("vps", prepare);
    await request("POST", startPath(), headers);
    vi.advanceTimersByTime(599_000);
    complete.mockImplementation(() => new Promise(() => {}));
    void request("GET", callback);
    vi.advanceTimersByTime(45_000);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(45_000);
    await expect(result).rejects.toThrow(/timed out/);
    expect(closeAllConnections).toHaveBeenCalledOnce();
  });

  it("never starts after abort, and tears down an interrupted session", async () => {
    await expect(authorizeInBrowser("vps", prepare, AbortSignal.abort())).rejects.toThrow(/closed/);
    expect(mocks.createServer).not.toHaveBeenCalled();
    const controller = new AbortController();
    const result = authorizeInBrowser("vps", prepare, controller.signal);
    await request("POST", startPath(), headers);
    controller.abort(new Error("sensitive-message"));
    await expect(result).rejects.toThrow(/Server connection closed/);
    expect(closeAllConnections).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
  });

  it("refuses unsafe destinations, provider changes and incorrect redirect URIs", async () => {
    await expect(authorizeInBrowser("<script>", prepare)).rejects.toThrow(/SSH host/);
    for (const url of [
      authorize.replace("auth.openai.com", "unrelated.invalid"),
      authorize.replace("49210", "50000"),
      authorize + "&state=another",
    ]) {
      prepare.mockReturnValueOnce({ url, complete });
      await expect(authorizeInBrowser("vps", prepare)).rejects.toThrow(/prepare/);
    }
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(3);
  });

  it("closes cleanly if the desktop browser cannot open", async () => {
    const result = authorizeInBrowser("vps", prepare);
    opener.emit("error", new Error("private path"));
    await expect(result).rejects.toThrow(/open a browser/);
    expect(closeAllConnections).toHaveBeenCalledOnce();
  });
});
