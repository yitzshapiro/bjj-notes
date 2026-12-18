import { authorizeInBrowser } from "./lib/coach-loopback";
import { prepareForVps } from "./lib/coach-pairing";
import { openTransfer, parseDestination } from "./lib/coach-ssh";

const usage = `pnpm coach:connect <ssh-host> [--account NUMBER | --new]

Run on the computer with your browser after deploying BJJ Notes.
Use the same trusted SSH destination you use to manage the VPS.
It must already be in known_hosts and allow key-based login and docker exec.
The default reconnects your active account, or starts a first sign-in.
Use --account with the number in Coach settings, or --new for another account.`;

async function main(argv: string[]) {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) {
    console.log(usage);
    return;
  }
  let failure = usage;
  try {
    const { host } = parseDestination(argv);
    console.log("Checking the BJJ Notes container on your VPS…");
    failure =
      "Couldn’t prepare the VPS. Check the deployed image, trusted SSH host, Docker access and account number.";
    const remote = await openTransfer(argv);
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
      console.log("Connected. Reload BJJ Notes and check Train → Coach settings. Select Use plan if needed.");
    } finally {
      remote.close();
    }
  } catch {
    console.error(failure);
    process.exitCode = 1;
  }
}

void main(process.argv.slice(2));
