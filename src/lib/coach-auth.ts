import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import {
  type Attempt,
  type Credentials,
  authorizationCode,
  digest,
  exchange,
  issuer,
  prepareAuthorization,
  random,
  redeem,
} from "./coach-oauth";
export { localOrigin } from "./coach-oauth";

export const bindingName = "bjj-coach-binding";
type Account = { id: string; client: string; subject: string; email: string; tokens?: Credentials };
type Pending = Attempt & {
  origin: string;
  binding: string;
  accountId?: string;
  result?: { client: string; code: string };
};
type Store = { host: string; accounts: Account[]; active?: string; pending?: Pending };

// Credentials live only on this installation. Cross-process locking protects rotating
// refresh tokens even when Next serves callbacks and coach requests in different workers.
function location() {
  const directory = process.env.BJJ_COACH_DIR?.trim();
  if (directory) {
    const owner = process.env.ALLOWED_GOOGLE_EMAIL?.trim().toLowerCase();
    if (!owner) throw new Error("Google allowlist required");
    return join(directory, digest(owner));
  }
  return join(
    homedir(),
    ".config",
    "bjj-notes",
    digest(process.cwd() + "\0" + process.env.ALLOWED_GOOGLE_EMAIL),
  );
}
async function readStore(dir: string): Promise<Store | null> {
  try {
    return JSON.parse(await readFile(join(dir, "accounts.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
export async function withStore<T>(fn: (store: Store) => Promise<T>): Promise<T> {
  const dir = location();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const release = await lock(dir, {
    retries: { retries: 16, minTimeout: 100, maxTimeout: 1000 },
    stale: 30_000,
  });
  try {
    const store = (await readStore(dir)) ?? { host: "urn:uuid:" + randomUUID(), accounts: [] };
    const result = await fn(store);
    const file = join(dir, random() + ".tmp");
    try {
      await writeFile(file, JSON.stringify(store), { mode: 0o600, flag: "wx" });
      await rename(file, join(dir, "accounts.json"));
    } finally {
      await rm(file, { force: true });
    }
    return result;
  } finally {
    await release();
  }
}

export async function providerStatus() {
  const store = await readStore(location());
  return {
    hasKey: Boolean(process.env.OPENAI_API_KEY?.trim()),
    accounts: (store?.accounts ?? []).map((a, index) => ({
      id: a.id,
      name: `${a.email || "ChatGPT"} · ${index + 1}`,
      connected: Boolean(a.tokens),
      active: a.id === store?.active,
    })),
  };
}
export type ProviderStatus = Awaited<ReturnType<typeof providerStatus>>;

export async function beginSignIn(origin: string, accountId?: string) {
  return withStore(async (store) => {
    const account = store.accounts.find((a) => a.id === accountId);
    if (accountId && !account) throw new Error("Invalid registration");
    const { url, pending } = prepareAuthorization(origin, store.host, account?.client);
    const binding = random();
    store.pending = { ...pending, origin, binding: digest(binding), accountId };
    return { url, binding };
  });
}

// Google session cookies on localhost aren't sent to the required 127.0.0.1
// callback. Park the one-use code and return to the authenticated origin first.
export async function receiveCode(params: URLSearchParams, host: string) {
  return withStore(async (store) => {
    const p = store.pending;
    if (
      !p ||
      p.result ||
      p.expires <= Date.now() ||
      p.state !== params.get("state") ||
      new URL(p.redirect).host !== host
    )
      throw new Error("Unexpected callback");
    const account = store.accounts.find((a) => a.id === p.accountId);
    const result = authorizationCode(params, p, account?.client);
    if (!result) {
      delete store.pending;
      return p.origin + "/train?tab=coach&connection=failed";
    }
    p.result = result;
    return p.origin + "/api/coach/connect?state=" + p.state;
  });
}

export function saveAccount(
  store: Store,
  client: string,
  identity: { subject: string; email: string },
  tokens: Credentials,
  accountId?: string,
) {
  const existing = store.accounts.find((a) => a.client === client);
  if ((accountId && existing?.id !== accountId) || (existing && existing.subject !== identity.subject))
    throw new Error("Registration mismatch");
  const account: Account = existing ?? { id: randomUUID(), client, ...identity };
  if (!existing) store.accounts.push(account);
  account.tokens = tokens;
  store.active = account.id;
  return existing ? "connected" : "welcome";
}

export async function finishSignIn(state: string, binding: string, host: string) {
  return withStore(async (store) => {
    const p = store.pending;
    if (
      !p?.result ||
      p.expires <= Date.now() ||
      p.state !== state ||
      p.binding !== digest(binding) ||
      new URL(p.origin).host !== host
    )
      throw new Error("Invalid sign-in");
    delete store.pending;
    try {
      const { tokens, identity } = await redeem(p, p.result);
      return { origin: p.origin, status: saveAccount(store, p.result.client, identity, tokens, p.accountId) };
    } catch {
      return { origin: p.origin, status: "failed" };
    }
  });
}

export async function selectAccount(id: string) {
  await withStore(async (store) => {
    if (!store.accounts.some((a) => a.id === id && a.tokens)) throw new Error("Sign in again");
    store.active = id;
  });
}

export async function getPlanToken(id: string) {
  return withStore(async (store) => {
    const account = store.accounts.find((a) => a.id === id && store.active === id);
    if (!account?.tokens) throw new Error("Sign in again");
    if (account.tokens.expires < Date.now() + 60_000) {
      account.tokens = await exchange(
        account.client,
        { grant_type: "refresh_token", refresh_token: account.tokens.refresh },
        account.tokens,
      );
    }
    return account.tokens.access;
  });
}

export async function disconnect(id: string) {
  return withStore(async (store) => {
    const account = store.accounts.find((a) => a.id === id);
    if (!account?.tokens) return true;
    let revoked = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const config = await fetch(issuer + "/.well-known/openid-configuration", {
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        });
        const { revocation_endpoint: url } = await config.json();
        if (new URL(url).origin !== issuer) break;
        const res = await fetch(url, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(4000),
          body: new URLSearchParams({
            token: account.tokens.refresh,
            token_type_hint: "refresh_token",
            client_id: account.client,
          }),
        });
        revoked = res.status === 200;
        if (res.status < 500) break;
      } catch {
        /* Try once more before removing the local tokens. */
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    delete account.tokens;
    if (store.active === id) delete store.active;
    if (store.pending?.accountId === id) delete store.pending;
    return revoked;
  });
}
