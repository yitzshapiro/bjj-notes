import { authorizeInBrowser } from "./lib/coach-loopback";
import { prepareForVps } from "./lib/coach-pairing";
import { openTransfer, parseDestination, SetupError } from "./lib/coach-ssh";

const usage = `pnpm coach:connect [-i KEY_PATH] <ssh-host> [--check | --repair-permissions | --account NUMBER | --new]

Run on the computer with your browser after deploying BJJ Notes.
Use the same trusted SSH destination you use to manage the VPS.
It must already be in known_hosts and allow docker exec.
Use -i or --identity for your SSH key. Answer OpenSSH prompts in Terminal.
Example: pnpm coach:connect -i ~/.ssh/your_key user@your-vps
Append --check to verify SSH, Docker and the receiver without opening a browser.
Use --repair-permissions to fix the known read-only scripts directory in the running
container (0444 to 0555 as container root), then connect as the normal app user.
The default reconnects your active account, or starts a first sign-in.
Use --account with the number in Coach settings, or --new for another account.`;

async function main(argv: string[]) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) {
    console.log(usage);
    return;
  }
  let failure = usage;
  try {
    const { host, repair } = parseDestination(argv);
    if (repair)
      console.log(
        "Checking /app/scripts as container root. Only the known 0444 directory will change to 0555.",
      );
    console.log("Checking BJJ Notes on your VPS. Answer any OpenSSH prompts in Terminal.");
    failure =
      "Couldn’t prepare the VPS. Check the deployed image, trusted SSH host, Docker access and account number.";
    const remote = await openTransfer(argv);
    if (!remote) {
      console.log(
        "SSH, Docker and the Coach receiver are ready. Run the command without --check to connect ChatGPT.",
      );
      return;
    }
    try {
      failure = "Couldn’t finish ChatGPT authorization. Check your plan permissions and try again.";
      await authorizeInBrowser(
        host,
        (origin) => {
          const authorization = prepareForVps(origin, remote.challenge);
          return {
            url: authorization.url,
            async complete(params) {
              const grant = await authorization.complete(params);
              failure =
                "The VPS didn’t confirm the connection. Check Coach settings before retrying. The VPS needs access to OpenAI’s account and model endpoints.";
              await remote.send(grant);
            },
          };
        },
        remote.signal,
      );
      console.log("Connected. Reload BJJ Notes and open Coach. Select Use plan in Coach settings if needed.");
    } finally {
      remote.close();
    }
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : failure);
    process.exitCode = 1;
  }
}

void main(process.argv.slice(2));
