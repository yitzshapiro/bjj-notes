import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sshArgs } from "./coach-ssh";

// Exercise the actual container shell fragments on temporary fixtures, without
// SSH, Docker, elevated privileges or a real account file.
describe.skipIf(process.platform === "win32")("VPS receiver filesystem checks", () => {
  let root: string;
  let scripts: string;
  let file: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "bjj-check-")));
    scripts = join(root, "scripts");
    file = join(scripts, "coach-vps.cjs");
    mkdirSync(scripts);
  });
  afterEach(() => {
    chmodSync(scripts, 0o700);
    rmSync(root, { recursive: true, force: true });
  });

  function run(command: string, extra: Record<string, string> = {}) {
    const script = command.replaceAll("/app/scripts", '"$TEST_DIR"');
    return spawnSync("/bin/sh", ["-c", script], {
      cwd: root,
      env: {
        NODE_ENV: "test",
        PATH: "/usr/bin:/bin",
        TEST_DIR: scripts,
        ALLOWED_GOOGLE_EMAIL: "test@example.invalid",
        BJJ_COACH_DIR: root,
        ...extra,
      },
      encoding: "utf8",
    });
  }

  function check() {
    const command = sshArgs(["vps", "--check"]).at(-1)!;
    return run(command.slice(1, -1));
  }

  function repair(directoryMode: string, fileMode = "0:0:444") {
    const args = sshArgs(["vps", "--repair-permissions"]);
    const command = args[args.indexOf("-c") + 1];
    // Simulate Linux stat on a root-owned image. The chmod runs for real,
    // only on our own temporary directory after the command's checks.
    const stub = `stat() {
      test "$1" = -c && test "$2" = %u:%g:%a || return 1
      case "$3" in
        .) echo "$DIR_MODE" ;;
        coach-vps.cjs) echo "$FILE_MODE" ;;
        *) return 1 ;;
      esac
    }
    chmod() {
      test "$PWD" = "$TEST_DIR" && test "$*" = "0555 ." || return 1
      command chmod 0555 .
    }`;
    return run(stub + "\n" + command.slice(1, -1), { DIR_MODE: directoryMode, FILE_MODE: fileMode });
  }

  it("distinguishes a missing, empty and non-traversable receiver", () => {
    expect(check().status).toBe(66);
    writeFileSync(file, "");
    expect(check().status).toBe(65);
    writeFileSync(file, "example");
    if (process.getuid?.() !== 0) {
      chmodSync(scripts, 0o444);
      expect(check().status).toBe(77);
      expect(statSync(scripts).mode & 0o777).toBe(0o444);
    }
    chmodSync(scripts, 0o555);
    expect(check().stdout).toBe("ready\n");
  });

  it("only fixes the known root-owned directory, leaving the file and data alone", () => {
    writeFileSync(file, "example", { mode: 0o444 });
    chmodSync(scripts, 0o544); // permit the test owner to cd as container root can
    expect(repair("0:0:444").status).toBe(0);
    expect(statSync(scripts).mode & 0o777).toBe(0o555);
    expect(statSync(file).mode & 0o777).toBe(0o444);
    expect(check().stdout).toBe("ready\n");
    expect(repair("0:0:555").status).toBe(0);
  });

  it("refuses an unexpected owner, mode, empty file or symlink", () => {
    expect(repair("0:0:444").status).toBe(66);
    writeFileSync(file, "");
    expect(repair("0:0:444").status).toBe(65);
    writeFileSync(file, "example");
    const mode = statSync(scripts).mode;
    expect(repair("1001:1001:444").status).toBe(74);
    expect(repair("0:0:700").status).toBe(74);
    expect(repair("0:0:444", "0:0:644").status).toBe(74);
    rmSync(file);
    symlinkSync(root, file);
    expect(repair("0:0:444").status).toBe(74);
    expect(statSync(scripts).mode).toBe(mode);
  });
});
