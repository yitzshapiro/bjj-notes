import { saveAccount, withStore } from "../../src/lib/coach-auth";
import { digest, random, verifyIdentity } from "../../src/lib/coach-oauth";
import { planModel } from "../../src/lib/coach-model";
import { challengeSchema, grantSchema } from "./coach-pairing";

// Only invoked inside the container via docker exec. No HTTP import endpoint.
export async function prepareImport(selection: string) {
  if (!process.env.BJJ_COACH_DIR?.trim() || !process.env.ALLOWED_GOOGLE_EMAIL?.trim()) {
    throw new Error("Missing VPS configuration");
  }
  if (!/^(?:default|new|[1-9][0-9]{0,4})$/.test(selection)) throw new Error("Invalid account selection");
  // Persist the host ID before starting authorization. Do not hold a file lock
  // for the minutes a user might need to approve the request in their browser.
  const { challenge, id, revision, active } = await withStore(async (store) => {
    const account =
      selection === "new"
        ? undefined
        : selection === "default"
          ? (store.accounts.find((a) => a.id === store.active) ??
            (store.accounts.length === 1 ? store.accounts[0] : undefined))
          : store.accounts[Number(selection) - 1];
    if (!account && selection !== "new" && (selection !== "default" || store.accounts.length)) {
      throw new Error("Choose an account");
    }
    return {
      challenge: challengeSchema.parse({
        version: 1,
        host: store.host,
        client: account?.client ?? null,
        nonce: random(),
      }),
      id: account?.id,
      revision: digest(account?.tokens?.refresh ?? ""),
      active: store.active,
    };
  });
  const deadline = Date.now() + 12 * 60_000;
  let used = false;
  return {
    challenge,
    async install(input: unknown) {
      if (used || Date.now() > deadline) throw new Error("Expired transfer");
      used = true;
      const { client, tokens } = grantSchema.parse(input);
      if ((challenge.client && challenge.client !== client) || tokens.expires <= Date.now() + 30_000)
        throw new Error("Expired credentials or mismatched client");
      // Verify on the receiving host too. Never accept a supplied subject or host ID.
      const identity = await verifyIdentity(tokens.idToken, client, challenge.nonce);
      await planModel(tokens.access);
      return withStore(async (store) => {
        const account = store.accounts.find((a) => a.client === client);
        if (
          challenge.host !== store.host ||
          active !== store.active ||
          id !== account?.id ||
          revision !== digest(account?.tokens?.refresh ?? "")
        )
          throw new Error("Registration changed during setup");
        return saveAccount(store, client, identity, tokens, id);
      });
    },
  };
}
