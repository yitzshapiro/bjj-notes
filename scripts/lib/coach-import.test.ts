import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT, generateKeyPair } from "jose";
import { disconnect, getPlanToken, providerStatus } from "../../src/lib/coach-auth";
import { prepareImport } from "./coach-import";
import { prepareForVps, type Challenge } from "./coach-pairing";

// Both sender and receiver verify real signatures, with a disposable test issuer.
const keys = vi.hoisted(() => ({ publicKey: undefined as CryptoKey | undefined }));
vi.mock("jose", async (original) => ({
  ...(await original<typeof import("jose")>()),
  createRemoteJWKSet: () => async () => keys.publicKey,
}));
const request = vi.fn<typeof fetch>();
const origin = "http://127.0.0.1:32100";
let folder: string;
let privateKey: CryptoKey;
const client = "oaiapp_fixture";
const access = "test-access";
const refresh = "test-refresh";
const visible = () => Response.json({ models: [{ slug: "example", visibility: "list" }] });

beforeEach(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  keys.publicKey = pair.publicKey;
  folder = await mkdtemp(join(tmpdir(), "bjj-vps-test-"));
  vi.stubEnv("BJJ_COACH_DIR", folder);
  vi.stubEnv("ALLOWED_GOOGLE_EMAIL", "athlete@example.invalid");
  vi.stubGlobal("fetch", request.mockReset().mockRejectedValue(new Error("Unexpected fetch")));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function signedGrant(
  challenge: Challenge,
  options: { sub?: string; clientId?: string; nonce?: string; access?: string } = {},
) {
  const clientId = options.clientId ?? challenge.client ?? client;
  const idToken = await new SignJWT({
    nonce: options.nonce ?? challenge.nonce,
    email: "owner@example.invalid",
  })
    .setProtectedHeader({ alg: "ES256" })
    .setSubject(options.sub ?? "verified-user")
    .setAudience(clientId)
    .setIssuer("https://auth.openai.com")
    .setExpirationTime("5m")
    .sign(privateKey);
  return {
    client: clientId,
    tokens: {
      access: options.access ?? access,
      refresh,
      idToken,
      expires: Date.now() + 3_600_000,
      scope: "chatgpt.tokens.use.direct resource.invoke",
    },
  };
}

async function pairFirst() {
  const receiver = await prepareImport("default");
  request.mockResolvedValueOnce(visible());
  await receiver.install(await signedGrant(receiver.challenge));
  return receiver;
}

describe("VPS coach registration", () => {
  it("provisions a host first, performs a fresh PKCE sign-in, verifies plan access and saves only on the VPS", async () => {
    const receiver = await prepareImport("default");
    const { challenge } = receiver;
    const attempt = prepareForVps(origin, challenge);
    const params = new URL(attempt.url).searchParams;
    expect(params.get("redirect_uri")).toBe(origin + "/auth/callback");
    expect(params.get("ext_agent_host_id")).toBe(challenge.host);
    expect(params.get("client_id")).toBe("dynamic_agent_client");
    expect(params.get("nonce")).toBe(challenge.nonce);
    expect(params.get("code_challenge_method")).toBe("S256");
    const { tokens } = await signedGrant(challenge);
    request.mockResolvedValueOnce(
      Response.json({
        access_token: access,
        refresh_token: refresh,
        id_token: tokens.idToken,
        expires_in: 3600,
        scope: tokens.scope,
        token_type: "Bearer",
      }),
    );
    const callback = new URLSearchParams({ state: params.get("state")!, code: "example", client_id: client });
    const grant = await attempt.complete(callback);
    expect(Object.keys(grant).sort()).toEqual(["client", "tokens"]);
    expect((await providerStatus()).accounts).toHaveLength(0);
    expect(request.mock.calls[0][0]).toBe("https://auth.openai.com/api/accounts/oauth/token");
    const form = request.mock.calls[0][1]?.body as URLSearchParams;
    expect(form.get("client_id")).toBe(client);
    expect(form.get("redirect_uri")).toBe(origin + "/auth/callback");
    expect(form.get("code_verifier")).toBeTruthy();
    request.mockResolvedValueOnce(visible());
    await receiver.install(grant);
    expect(request.mock.calls[1][0]).toBe("https://api.openai.com/v1/models");
    expect(request).toHaveBeenCalledTimes(2);
    const status = await providerStatus();
    expect(status.accounts).toHaveLength(1);
    expect(JSON.stringify(status)).not.toContain(refresh);
    expect(status.accounts[0]).toMatchObject({ connected: true, active: true });
    expect(await getPlanToken(status.accounts[0].id)).toBe(access);
    const [subdir] = await readdir(folder);
    expect((await stat(join(folder, subdir, "accounts.json"))).mode & 0o777).toBe(0o600);
    const next = await prepareImport("default");
    expect(next.challenge).toMatchObject({ client, host: challenge.host });
    expect(next.challenge.nonce).not.toBe(challenge.nonce);
    expect(JSON.stringify(next.challenge)).not.toContain(access);
    expect(new URL(prepareForVps(origin, next.challenge).url).searchParams.get("client_id")).toBe(client);
    await expect(attempt.complete(callback)).rejects.toThrow();
    await expect(receiver.install(grant)).rejects.toThrow();
  });

  it("keeps the original registration when a reconnect changes subjects", async () => {
    await pairFirst();
    const next = await prepareImport("1");
    request.mockResolvedValueOnce(visible());
    await expect(
      next.install(await signedGrant(next.challenge, { sub: "wrong", access: "other" })),
    ).rejects.toThrow("Registration mismatch");
    const [account] = (await providerStatus()).accounts;
    expect(await getPlanToken(account.id)).toBe(access);
  });
  it("keeps accounts separate and requires explicit selection when ambiguous", async () => {
    const first = await pairFirst();
    const second = await prepareImport("new");
    expect(second.challenge.client).toBeNull();
    expect(second.challenge.host).toBe(first.challenge.host);
    request.mockResolvedValueOnce(visible());
    await second.install(await signedGrant(second.challenge, { sub: "two", clientId: "oaiapp_second" }));
    const records = (await providerStatus()).accounts;
    expect(records.map((a) => a.active)).toEqual([false, true]);
    expect((await prepareImport("1")).challenge.client).toBe(client);
    expect((await prepareImport("2")).challenge.client).toBe("oaiapp_second");
    await expect(prepareImport("3")).rejects.toThrow();
    request
      .mockResolvedValueOnce(Response.json({ revocation_endpoint: "https://auth.openai.com/revoke" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await disconnect(records[1].id);
    await expect(prepareImport("default")).rejects.toThrow();
  });
  it("isolates a changed Google allowlist from the previous account", async () => {
    const first = await pairFirst();
    vi.stubEnv("ALLOWED_GOOGLE_EMAIL", "other@example.invalid");
    expect((await providerStatus()).accounts).toHaveLength(0);
    expect((await prepareImport("default")).challenge.host).not.toBe(first.challenge.host);
    vi.stubEnv("ALLOWED_GOOGLE_EMAIL", "");
    await expect(prepareImport("default")).rejects.toThrow();
  });
  it("blocks expired credentials, replay, cross-host substitution and forged claims", async () => {
    for (const issue of ["scope", "old", "host", "client", "signature", "nonce"]) {
      const receiver = await prepareImport("default");
      const grant = await signedGrant(receiver.challenge);
      if (issue === "scope") grant.tokens.scope = "openid";
      if (issue === "old") grant.tokens.expires = Date.now() - 100;
      if (issue === "client") grant.client = "different";
      if (issue === "signature") grant.tokens.idToken += "x";
      if (issue === "nonce")
        grant.tokens.idToken = (await signedGrant(receiver.challenge, { nonce: "other" })).tokens.idToken;
      const data = issue === "host" ? { ...grant, host: "other" } : grant;
      await expect(receiver.install(data)).rejects.toThrow();
      await expect(receiver.install(data)).rejects.toThrow("Expired transfer");
    }
    expect(request).not.toHaveBeenCalled();
    expect((await providerStatus()).accounts).toHaveLength(0);
  });
  it("rejects a stale approval if the server was disconnected or switched in the meantime", async () => {
    await pairFirst();
    const original = await prepareImport("default");
    const newer = await prepareImport("new");
    request.mockResolvedValueOnce(visible()).mockResolvedValueOnce(visible());
    await newer.install(await signedGrant(newer.challenge, { clientId: "second" }));
    await expect(original.install(await signedGrant(original.challenge))).rejects.toThrow("changed");
  });
  it("checks availability before replacing any active plan", async () => {
    await pairFirst();
    const next = await prepareImport("default");
    request.mockResolvedValueOnce(Response.json({ models: [] }));
    await expect(next.install(await signedGrant(next.challenge, { access: "other" }))).rejects.toThrow();
    expect(await getPlanToken((await providerStatus()).accounts[0].id)).toBe(access);
  });
  it("aborts invalid requests before exchanging a code", async () => {
    const { challenge } = await prepareImport("default");
    expect(() => prepareForVps(origin, { ...challenge, client: "dynamic_agent_client" })).toThrow();
    expect(() => prepareForVps(origin, { ...challenge, host: "urn:uuid:" + "-".repeat(36) })).toThrow();
    expect(() => prepareForVps("https://example.invalid", challenge)).toThrow();
    const attempt = prepareForVps(origin, challenge);
    await expect(attempt.complete(new URLSearchParams({ state: "wrong", code: "bad" }))).rejects.toThrow();
    const state = new URL(attempt.url).searchParams.get("state")!;
    await expect(attempt.complete(new URLSearchParams({ state, code: "bad" }))).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});
