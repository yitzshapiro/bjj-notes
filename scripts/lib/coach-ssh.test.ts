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
  const stderr = new PassThrough();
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
  spawn.mockReturnValueOnce(Object.assign(events, { stdin, stdout, stderr, kill }));
  return { stdin, stdout, stderr, kill, events, finish, received: () => received };
}

async function connected() {
  const ssh = fakeSsh();
  const pending = openTransfer(["operator@my-vps"]);
  ssh.stdout.write(JSON.stringify(challenge) + "\n");
  const transfer = await pending;
  if (!transfer) throw new Error("Expected an interactive transfer");
  return { ssh, transfer };
}

afterEach(() => {
  spawn.mockReset();
  vi.useRealTimers();
});

describe("coach SSH destination", () => {
  it("allows local SSH prompts and runs a fixed command without a remote TTY", () => {
    expect(parseDestination(["my-vps"])).toEqual({ host: "my-vps", selection: "default" });
    expect(parseDestination(["ops@192.0.2.25", "--new"])).toEqual({
      host: "ops@192.0.2.25",
      selection: "new",
    });
    expect(sshArgs(["ops@example.invalid", "--account", "23"])).toEqual([
      "-T",
      "-o",
      "BatchMode=no",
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
      "sh",
      "-c",
      expect.stringMatching(/exec node \/app\/scripts\/coach-vps\.cjs 23'$/),
    ]);
  });

  it.each(["-i", "--identity"])(
    "passes %s as a local identity without changing the remote command",
    (option) => {
      const key = "/path with spaces/private-key";
      const args = [option, key, "ops@192.0.2.25", "--account", "2"];
      expect(parseDestination(args)).toEqual({ identity: key, host: "ops@192.0.2.25", selection: "2" });
      const ssh = sshArgs(args);
      expect(ssh.slice(0, 5)).toEqual(["-T", "-i", key, "-o", "IdentitiesOnly=yes"]);
      expect(ssh.slice(ssh.indexOf("--") + 1)).toEqual([
        "ops@192.0.2.25",
        "docker",
        "exec",
        "-i",
        "bjj-notes",
        "sh",
        "-c",
        expect.stringMatching(/exec node \/app\/scripts\/coach-vps\.cjs 2'$/),
      ]);
    },
  );

  it.each([
    [],
    ["-V"],
    ["-i"],
    ["-i", "key"],
    ["-i", "", "vps"],
    ["-i", "key\npath", "vps"],
    ["--identity", "-oProxyCommand=whoami", "vps"],
    ["-i", "key", "-i", "other", "vps"],
    ["vps", "--check", "--new"],
    ["vps", "--check", "--repair-permissions"],
    ["vps", "--repair-permissions", "--account", "2"],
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

describe("VPS setup diagnostics", () => {
  it("checks the receiver with no grant or browser handoff", async () => {
    const ssh = fakeSsh();
    const pending = openTransfer(["-i", "~/.ssh/key", "vps", "--check"]);
    const args = spawn.mock.calls[0][1] as string[];
    expect(args.slice(args.indexOf("--") + 1, -1)).toEqual([
      "vps",
      "docker",
      "exec",
      "bjj-notes",
      "sh",
      "-c",
    ]);
    expect(args.at(-1)).toContain("test -x /app/scripts || exit 77");
    expect(args.at(-1)).toMatch(/echo ready'$/);
    expect(args.join(" ")).not.toMatch(/--user|chmod|exec node/);
    expect(args.at(-1)).not.toContain("~/.ssh/key");
    expect(ssh.stdin.writableEnded).toBe(true);
    ssh.finish(0, "ready\n");
    await expect(pending).resolves.toBeNull();
    expect(ssh.received()).toBe("");
  });

  it.each([
    { code: 255, message: "user@host: Permission denied (publickey).", reason: "SSH authentication failed" },
    {
      code: 255,
      message: "Warning: Identity file example not accessible: No such file",
      reason: "identity file",
    },
    { code: 255, message: "Host key verification failed.", reason: "verify this VPS" },
    { code: 255, message: "connect to host vps port 22: Connection refused", reason: "reach the VPS" },
    {
      code: 1,
      message: "permission denied while trying to connect to the Docker daemon socket",
      reason: "Docker is unavailable",
    },
    {
      code: 1,
      message: "Error response from daemon: No such container: bjj-notes",
      reason: "missing or stopped",
    },
    {
      code: 1,
      message: "Error: Cannot find module '/app/scripts/coach-vps.cjs'",
      reason: "no Coach receiver",
    },
    { code: 78, message: "", reason: "writable volume" },
    { code: 66, message: "", reason: "no Coach receiver" },
    { code: 65, message: "", reason: "empty" },
    { code: 73, message: "", reason: "can’t read it" },
    { code: 74, message: "", reason: "don’t match" },
    { code: 77, message: "", reason: "--repair-permissions" },
  ])("explains $reason without echoing raw stderr", async ({ code, message, reason }) => {
    const ssh = fakeSsh();
    const pending = openTransfer(["vps", "--check"]);
    ssh.stdout.end();
    await new Promise((resolve) => setImmediate(resolve));
    ssh.stderr.write(message + "\nprivate example data\n");
    ssh.finish(code);
    await expect(pending).rejects.toThrow(reason);
    await expect(pending).rejects.not.toThrow("private example data");
  });
  it("requires a clean exit even if the check says ready", async () => {
    const ssh = fakeSsh();
    const pending = openTransfer(["vps", "--check"]);
    ssh.finish(1, "ready\n");
    await expect(pending).rejects.toThrow("Unexpected VPS check response");
  });
});

describe("one-time directory repair", () => {
  it("isolates the guarded repair from stdin and runs the receiver as the normal app user", () => {
    const args = sshArgs(["vps", "--repair-permissions"]);
    const cmd = args.slice(args.indexOf("vps") + 1);
    expect(cmd.slice(0, 7)).toEqual(["docker", "exec", "--user", "0:0", "bjj-notes", "/bin/sh", "-c"]);
    expect(cmd[7]).not.toMatch(/exec node|accounts\.json|BJJ_COACH_DIR/);
    expect(cmd.slice(8, 10)).toEqual(["</dev/null", "&&"]);
    const normal = sshArgs(["vps"]);
    expect(cmd.slice(10)).toEqual(normal.slice(normal.indexOf("vps") + 1));
    expect(normal.join(" ")).not.toMatch(/chmod|--user/);
  });
});

describe("one-use coach transfer", () => {
  it("waits for the challenge, writes one grant to stdin and requires a successful exit", async () => {
    const { ssh, transfer } = await connected();
    expect(spawn).toHaveBeenCalledExactlyOnceWith("ssh", sshArgs(["operator@my-vps"]), {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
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
    if (!transfer) throw new Error("Expected a transfer");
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
    await expect(pending).rejects.toThrow(/^Unexpected VPS response/);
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
    const rejected = expect(openTransfer(["my-vps"])).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ssh.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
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
