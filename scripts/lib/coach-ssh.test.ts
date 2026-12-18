import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Challenge, Grant } from "./coach-pairing";
import { openTransfer, parseDestination, sshArgs } from "./coach-ssh";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

const challenge: Challenge = {
  version: 1,
  host: "urn:uuid:cbb070a0-1f97-49ca-98c2-5aeb8229808f",
  nonce: "n".repeat(43),
  client: "oaiapp_test",
};
const grant: Grant = {
  client: challenge.client!,
  tokens: {
    access: "test-private-access",
    refresh: "test-private-refresh",
    idToken: "test-private-id-token",
    scope: "openid chatgpt.tokens.use.direct",
    expires: 2_100_000_000_000,
  },
};

function fakeSsh() {
  const events = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let received = "";
  stdin.on("data", (chunk) => {
    received += chunk.toString();
  });
  function finish(code: number | null, output = "") {
    if (!stdout.writableEnded) stdout.end(output);
    events.emit("close", code);
  }
  const kill = vi.fn(() => {
    finish(null);
    return true;
  });
  spawn.mockReturnValueOnce(Object.assign(events, { stdin, stdout, kill }));
  return { stdin, stdout, kill, events, finish, received: () => received };
}

async function connected() {
  const ssh = fakeSsh();
  const pending = openTransfer(["operator@my-vps"]);
  ssh.stdout.write(JSON.stringify(challenge) + "\n");
  const transfer = await pending;
  return { ssh, transfer };
}

afterEach(() => {
  spawn.mockReset();
  vi.useRealTimers();
});

describe("coach SSH destination", () => {
  it("uses a fixed, noninteractive container command with a verified destination", () => {
    expect(parseDestination(["my-vps"])).toEqual({ host: "my-vps", selection: "default" });
    expect(parseDestination(["ops@192.0.2.25", "--new"])).toEqual({
      host: "ops@192.0.2.25",
      selection: "new",
    });
    expect(sshArgs(["ops@example.invalid", "--account", "23"])).toEqual([
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ForwardAgent=no",
      "-o",
      "ClearAllForwardings=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      "--",
      "ops@example.invalid",
      "docker",
      "exec",
      "-i",
      "bjj-notes",
      "node",
      "/app/scripts/coach-vps.cjs",
      "23",
    ]);
  });

  it.each([
    [],
    ["-V"],
    ["ssh://example.invalid"],
    ["host:22"],
    ["ops@host name"],
    ["ops@host\nother"],
    ["a".repeat(321)],
    ["host", "other"],
    ["host", "--account"],
    ["host", "--account", "0"],
    ["host", "--account", "100000"],
    ["host", "--account", "3 extra"],
    ["host", "--new", "--account", "2"],
  ])("rejects invalid arguments before invoking SSH (%#)", async (...args) => {
    await expect(openTransfer(args)).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("one-use coach transfer", () => {
  it("waits for the challenge, writes one grant to stdin and requires a successful exit", async () => {
    const { ssh, transfer } = await connected();
    expect(spawn).toHaveBeenCalledExactlyOnceWith("ssh", sshArgs(["operator@my-vps"]), {
      shell: false,
      stdio: ["pipe", "pipe", "ignore"],
    });
    expect(transfer.challenge).toEqual(challenge);
    expect(ssh.received()).toBe("");
    const complete = vi.fn();
    const sent = transfer.send(grant).then(complete);
    expect(ssh.stdin.writableEnded).toBe(true);
    expect(ssh.received()).toBe(JSON.stringify(grant));
    expect(JSON.stringify(spawn.mock.calls)).not.toContain("test-private");
    await expect(transfer.send(grant)).rejects.toThrow("Connection closed");
    ssh.stdout.write("connected\n");
    await new Promise((resolve) => setImmediate(resolve));
    expect(complete).not.toHaveBeenCalled();
    ssh.finish(0);
    await sent;
    expect(complete).toHaveBeenCalledOnce();
    expect(ssh.received()).toBe(JSON.stringify(grant));
    transfer.close();
  });

  it("accepts a fragmented challenge for a new registration", async () => {
    const ssh = fakeSsh();
    const pending = openTransfer(["my-vps", "--new"]);
    const line = JSON.stringify({ ...challenge, client: null });
    ssh.stdout.write(line.slice(0, 40));
    ssh.stdout.write(line.slice(40) + "\r\n");
    const transfer = await pending;
    expect(transfer.challenge.client).toBeNull();
    transfer.close();
    expect(ssh.stdin.destroyed).toBe(true);
    expect(ssh.kill).toHaveBeenCalledOnce();
    expect(ssh.received()).toBe("");
  });

  it.each([
    "login banner",
    JSON.stringify(challenge) + " ".repeat(1024),
    JSON.stringify({ ...challenge, version: 2 }),
    JSON.stringify({ ...challenge, nonce: "short" }),
    JSON.stringify({ ...challenge, host: "not-a-host-id" }),
    JSON.stringify({ ...challenge, client: "dynamic_agent_client" }),
    JSON.stringify({ ...challenge, extra: "private material" }),
  ])("refuses an invalid challenge without echoing it (%#)", async (line) => {
    const ssh = fakeSsh();
    const pending = openTransfer(["my-vps"]);
    ssh.stdout.write(line + "\n");
    await expect(pending).rejects.toThrow(/^Could not prepare the VPS$/);
    expect(ssh.kill).toHaveBeenCalledOnce();
    expect(ssh.received()).toBe("");
  });

  it("rejects an SSH startup failure before receiving any challenge", async () => {
    const ssh = fakeSsh();
    const pending = openTransfer(["my-vps"]);
    ssh.events.emit("error", new Error("private error details"));
    ssh.finish(255);
    await expect(pending).rejects.toThrow(/^Could not prepare the VPS$/);
    expect(ssh.received()).toBe("");
  });

  it.each([0, 255])("aborts when SSH ends with code %i during interactive authorization", async (code) => {
    const { ssh, transfer } = await connected();
    const ended = once(ssh.stdout, "end");
    ssh.finish(code);
    await ended;
    expect(transfer.signal.aborted).toBe(true);
    await expect(transfer.send(grant)).rejects.toThrow("Connection closed");
    expect(ssh.received()).toBe("");
  });

  it.each([
    { code: 0, output: "" },
    { code: 0, output: "failed: sensitive response\n" },
    { code: 1, output: "connected\n" },
  ])("rejects missing or invalid acknowledgements and failed exits (%#)", async ({ code, output }) => {
    const { ssh, transfer } = await connected();
    const sent = transfer.send(grant);
    ssh.finish(code, output);
    await expect(sent).rejects.toThrow(/^Unconfirmed transfer$/);
    transfer.close();
  });

  it("closes a stalled connection before authorization", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ssh = fakeSsh();
    const rejected = expect(openTransfer(["my-vps"])).rejects.toThrow("Could not prepare the VPS");
    await vi.advanceTimersByTimeAsync(25_000);
    await rejected;
    expect(ssh.kill).toHaveBeenCalled();
    expect(ssh.received()).toBe("");
  });

  it("clears the handshake timer and bounds the wait for confirmation", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { ssh, transfer } = await connected();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ssh.kill).not.toHaveBeenCalled();
    const rejected = expect(transfer.send(grant)).rejects.toThrow("Unconfirmed transfer");
    await vi.advanceTimersByTimeAsync(45_000);
    await rejected;
    expect(ssh.kill).toHaveBeenCalled();
  });
});
