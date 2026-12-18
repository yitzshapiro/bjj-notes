import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { challengeSchema, type Grant } from "./coach-pairing";

export function parseDestination(argv: string[]) {
  const [host, ...args] = argv;
  if (
    !host ||
    !/^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(host) ||
    host.length > 320
  )
    throw new Error("Expected an SSH alias or user@host");
  if (args.length === 0) return { host, selection: "default" };
  if (args.length === 1 && args[0] === "--new") return { host, selection: "new" };
  if (args.length === 2 && args[0] === "--account" && /^[1-9][0-9]{0,4}$/.test(args[1]))
    return { host, selection: args[1] };
  throw new Error("Check the account selection");
}

export function sshArgs(argv: string[]) {
  const { host, selection } = parseDestination(argv);
  return [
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
    host,
    "docker",
    "exec",
    "-i",
    "bjj-notes",
    "node",
    "/app/scripts/coach-vps.cjs",
    selection,
  ];
}

// Establish a single verified SSH session before opening the browser. Do not
// give the remote host a shell command containing any OAuth values.
export async function openTransfer(argv: string[]) {
  const ssh = spawn("ssh", sshArgs(argv), { shell: false, stdio: ["pipe", "pipe", "ignore"] });
  const controller = new AbortController();
  const output = createInterface({ input: ssh.stdout, terminal: false })[Symbol.asyncIterator]();
  const close = () => {
    ssh.stdin.destroy();
    ssh.kill();
  };
  const done = new Promise<boolean>((resolve) => {
    ssh.once("error", () => {
      controller.abort();
      resolve(false);
    });
    ssh.once("close", (code) => {
      if (code !== 0) controller.abort();
      resolve(code === 0);
    });
  });
  ssh.stdin.on("error", () => controller.abort());
  // A clean close before the first byte is sent is also a broken connection.
  let sent = false;
  ssh.stdout.once("end", () => {
    if (!sent) controller.abort();
  });
  const timer = setTimeout(close, 25_000);
  try {
    const line = await output.next();
    if (line.done || controller.signal.aborted || line.value.length > 1024)
      throw new Error("VPS unavailable");
    const challenge = challengeSchema.parse(JSON.parse(line.value));
    return {
      challenge,
      signal: controller.signal,
      close,
      async send(grant: Grant) {
        if (sent || controller.signal.aborted) throw new Error("Connection closed");
        sent = true;
        const timeout = setTimeout(close, 45_000);
        try {
          ssh.stdin.end(JSON.stringify(grant));
          const receipt = await output.next();
          if (receipt.done || receipt.value !== "connected" || !(await done))
            throw new Error("Unconfirmed transfer");
        } finally {
          clearTimeout(timeout);
        }
      },
    };
  } catch {
    close();
    throw new Error("Could not prepare the VPS");
  } finally {
    clearTimeout(timer);
  }
}
