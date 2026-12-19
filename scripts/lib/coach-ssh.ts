import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { challengeSchema, type Grant } from "./coach-pairing";

export function parseDestination(argv: string[]) {
  const args = [...argv];
  let identity: string | undefined;
  if (args[0] === "-i" || args[0] === "--identity") {
    args.shift();
    identity = args.shift();
    if (!identity?.trim() || identity.startsWith("-") || /[\r\n\0]/.test(identity))
      throw new Error("Expected a key path after -i");
  }
  const host = args.shift();
  if (
    !host ||
    !/^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(host) ||
    host.length > 320
  )
    throw new Error("Expected an SSH alias or user@host");
  if (args.length === 0) return { host, identity, selection: "default" };
  if (args.length === 1 && args[0] === "--check") return { host, identity, selection: "check" };
  if (args.length === 1 && args[0] === "--repair-permissions")
    return { host, identity, selection: "default", repair: true };
  if (args.length === 1 && args[0] === "--new") return { host, identity, selection: "new" };
  if (args.length === 2 && args[0] === "--account" && /^[1-9][0-9]{0,4}$/.test(args[1]))
    return { host, identity, selection: args[1] };
  throw new Error("Check the account selection");
}

// Affected images have a root-owned 0444 directory as well as a 0444 file.
// Only an explicit repair may change it. Pin the directory with cd and apply
// chmod to "." only. Never run the receiver or read OAuth input as root.
const repairDirectory = `test -d /app/scripts || exit 66
test ! -L /app/scripts && cd -P /app/scripts && test "$PWD" = /app/scripts || exit 74
test ! -L coach-vps.cjs || exit 74
test -f coach-vps.cjs || exit 66
test -s coach-vps.cjs || exit 65
case "$(stat -c %u:%g:%a .)" in
  0:0:444)
    test "$(stat -c %u:%g:%a coach-vps.cjs)" = 0:0:444 || exit 74
    chmod 0555 . || exit 74 ;;
  0:0:555|0:0:755) : ;;
  *) exit 74 ;;
esac`;

const checkReceiver = `test -d /app/scripts || exit 66
test -x /app/scripts || exit 77
test -f /app/scripts/coach-vps.cjs || exit 66
test -s /app/scripts/coach-vps.cjs || exit 65
test -r /app/scripts/coach-vps.cjs || exit 73
test -n "$ALLOWED_GOOGLE_EMAIL" && test -d "$BJJ_COACH_DIR" && test -r "$BJJ_COACH_DIR" &&
  test -w "$BJJ_COACH_DIR" && test -x "$BJJ_COACH_DIR" || exit 78`;

export function sshArgs(argv: string[]) {
  const { host, identity, selection, repair } = parseDestination(argv);
  const args = [
    "-T",
    ...(identity ? ["-i", identity, "-o", "IdentitiesOnly=yes"] : []),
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
    host,
  ];
  // OpenSSH joins remote arguments. Only fixed shell text and a validated
  // selection reach the login shell. Evaluate the variables in the container.
  if (repair) {
    args.push(
      "docker",
      "exec",
      "--user",
      "0:0",
      "bjj-notes",
      "/bin/sh",
      "-c",
      `'${repairDirectory}'`,
      "</dev/null",
      "&&",
    );
  }
  const check = selection === "check";
  const action = check ? "echo ready" : "exec node /app/scripts/coach-vps.cjs " + selection;
  return [
    ...args,
    "docker",
    "exec",
    ...(check ? [] : ["-i"]),
    "bjj-notes",
    "sh",
    "-c",
    `'${checkReceiver}\n${action}'`,
  ];
}

// Only fixed, actionable messages may reach the CLI. Never echo remote output.
export class SetupError extends Error {}

function setupFailure(details: string, code: number | null) {
  if (/host key verification failed|host identification has changed|strict checking/i.test(details))
    return "SSH couldn’t verify this VPS. Verify the host key with your provider before connecting.";
  if (/identity file .*not accessible|load key .*:|no such identity|bad permissions/i.test(details))
    return "OpenSSH couldn’t use the identity file. Check the path and permissions of your -i key.";
  if (code === 77)
    return "The app can’t enter /app/scripts. Run the connection command with --repair-permissions instead of --check to fix the affected image.";
  if (code === 74)
    return "The receiver permissions don’t match the known image problem or the directory can’t be changed. Rebuild with the fixed Dockerfile.";
  if (code === 73)
    return "The Coach receiver exists but the app can’t read it. Rebuild with the fixed Dockerfile.";
  if (code === 65) return "The Coach receiver is empty. Rebuild the VPS image.";
  if (code === 66 || /cannot find module ['"]\/app\/scripts\/coach-vps\.cjs/i.test(details))
    return "SSH and Docker work, but the container has no Coach receiver. Deploy the updated image and Compose file first.";
  if (/no such container|container .* is not running/i.test(details))
    return "SSH connected, but the bjj-notes container is missing or stopped. Check the VPS deployment.";
  if (
    /docker.*(?:not found|permission denied)|permission denied.*docker|cannot connect to the docker daemon/i.test(
      details,
    )
  )
    return "SSH connected, but Docker is unavailable to this login. Check docker exec access on the VPS.";
  if (/permission denied|authentication failed|too many authentication failures/i.test(details))
    return "SSH authentication failed. Use the same login and -i key as your usual ssh command, and enter the passphrase in Terminal.";
  if (code === 255) return "SSH couldn’t reach the VPS. Check the hostname, network and SSH configuration.";
  if (code === 78)
    return "The Coach receiver needs its private writable volume and configured Google email. Check the VPS Compose configuration.";
  if (code === 1)
    return "The VPS couldn’t start the Coach receiver. Check the deployed version, volume permissions and account selection.";
  return "Could not prepare the VPS";
}

// Establish a single verified SSH session before opening the browser. Do not
// give the remote host a shell command containing any OAuth values.
export async function openTransfer(argv: string[]) {
  const check = parseDestination(argv).selection === "check";
  // OpenSSH reads interactive credentials directly from /dev/tty on the Mac.
  // Do not allocate a remote pseudo-terminal or share our private stdin pipe.
  const ssh = spawn("ssh", sshArgs(argv), { shell: false, stdio: ["pipe", "pipe", "pipe"] });
  const controller = new AbortController();
  const output = createInterface({ input: ssh.stdout, terminal: false })[Symbol.asyncIterator]();
  let sent = false;
  let diagnostics = "";
  ssh.stderr.on("data", (chunk: Buffer) => {
    if (!sent && diagnostics.length < 8192)
      diagnostics += chunk.toString().slice(0, 8192 - diagnostics.length);
  });
  const close = () => {
    ssh.stdin.destroy();
    ssh.kill();
  };
  const done = new Promise<number | null>((resolve) => {
    ssh.once("error", () => {
      controller.abort();
      resolve(null);
    });
    ssh.once("close", (code) => {
      if (code !== 0) controller.abort();
      resolve(code);
    });
  });
  ssh.stdin.on("error", () => controller.abort());
  // A clean close before the first byte is sent is also a broken connection.
  ssh.stdout.once("end", () => {
    if (!sent && !check) controller.abort();
  });
  if (check) ssh.stdin.end();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    close();
  }, 120_000);
  try {
    const line = await output.next();
    if (line.done) {
      // Wait for stderr to drain before classifying an SSH or Docker error.
      const code = await done;
      throw new SetupError(
        timedOut
          ? "SSH setup timed out. Retry and answer the prompt in Terminal."
          : setupFailure(diagnostics, code),
      );
    }
    if (check) {
      if (line.value !== "ready" || (await done) !== 0)
        throw new SetupError("Unexpected VPS check response. Verify the deployed receiver version.");
      return null;
    }
    if (controller.signal.aborted || line.value.length > 1024) throw new Error("VPS unavailable");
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
          if (receipt.done || receipt.value !== "connected" || (await done) !== 0)
            throw new Error("Unconfirmed transfer");
        } finally {
          clearTimeout(timeout);
        }
      },
    };
  } catch (error) {
    close();
    if (error instanceof SetupError) throw error;
    throw new SetupError(
      "Unexpected VPS response. Check the deployed receiver version and SSH login banners.",
    );
  } finally {
    clearTimeout(timer);
  }
}
