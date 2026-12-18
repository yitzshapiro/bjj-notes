import { prepareImport } from "./lib/coach-import";

async function main() {
  if (process.stdin.isTTY) throw new Error("SSH pipe required");
  const receiver = await prepareImport(process.argv[2] ?? "default");
  process.stdout.write(JSON.stringify(receiver.challenge) + "\n");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 128 * 1024) throw new Error("Transfer too large");
    chunks.push(chunk);
  }
  if (!length) return;
  await receiver.install(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  process.stdout.write("connected\n");
}

// Never print request data, validation errors, provider responses or a stack trace.
const timeout = setTimeout(() => process.exit(1), 13 * 60_000);
timeout.unref();
main().catch(() => {
  process.exitCode = 1;
});
