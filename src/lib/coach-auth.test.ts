import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  beginSignIn, disconnect, finishSignIn, getPlanToken, localOrigin,
  providerStatus, receiveCode, selectAccount,
} from "./coach-auth";

const sandbox = vi.hoisted(() => ({ home: "", verify: vi.fn() }));
vi.mock("node:os", async (original) => ({
  ...await original<typeof import("node:os")>(),
  homedir: () => {
    if (!sandbox.home) throw new Error("Missing temporary account directory");
    return sandbox.home;
  },
}));
vi.mock("jose", () => ({
  createRemoteJWKSet: (url: URL) => url.href,
  jwtVerify: sandbox.verify,
}));

const request = vi.fn<typeof fetch>();
const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const host = "localhost:3100";
const origin = "http://" + host;
const loopback = "127.0.0.1:3100";
const client = "test-issued-client";
const token = {
  token_type: "Bearer", scope: "openid chatgpt.tokens.use.direct", id_token: "test-id",
  access_token: "test-access", refresh_token: "test-refresh", expires_in: 3600,
};

beforeEach(async () => {
  vi.stubEnv("BJJ_COACH_DIR", undefined);
  sandbox.home = await mkdtemp(join(tmpdir(), "bjj-coach-test-"));
  vi.stubEnv("ALLOWED_GOOGLE_EMAIL", "student@example.invalid");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubGlobal("fetch", request.mockReset().mockRejectedValue(new Error("Unexpected fetch")));
  sandbox.verify.mockReset();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (sandbox.home) await rm(sandbox.home, { recursive: true, force: true });
  sandbox.home = "";
});

async function start(account?: string, issued = client) {
  const { url, binding } = await beginSignIn(origin, account);
  const authorize = new URL(url);
  const params = authorize.searchParams;
  const state = params.get("state")!;
  const nonce = params.get("nonce")!;
  const callback = new URLSearchParams({ state, code: "test-code", client_id: issued });
  return { authorize, params, state, nonce, callback, binding };
}

function authorizeToken(nonce: string, subject = "student", overrides: Partial<typeof token> = {}) {
  request.mockResolvedValueOnce(Response.json({ ...token, ...overrides }));
  sandbox.verify.mockResolvedValueOnce({ payload: { nonce, sub: subject, email: "student@example.invalid" } });
}

async function connect(issued = client, expiresIn = token.expires_in) {
  const flow = await start(undefined, issued);
  await receiveCode(flow.callback, loopback);
  authorizeToken(flow.nonce, "student", { access_token: issued + "-access", expires_in: expiresIn });
  expect(await finishSignIn(flow.state, flow.binding, host)).toEqual({ origin, status: "welcome" });
  return (await providerStatus()).accounts.find((a) => a.active)!.id;
}

function body(call: number) {
  const [, options] = request.mock.calls[call];
  expect(options).toMatchObject({ method: "POST", redirect: "error" });
  expect(options?.body).toBeInstanceOf(URLSearchParams);
  return Object.fromEntries(options?.body as URLSearchParams);
}

describe("local ChatGPT sign-in", () => {
  it("rejects remote hosts even when starting sign-in directly", async () => {
    await expect(beginSignIn("https://example.com")).rejects.toThrow("Loopback");
  });
  it("only permits a matching loopback origin and host for initiation", () => {
    expect(localOrigin(origin, host)).toBe(true);
    expect(localOrigin("http://" + loopback, loopback)).toBe(true);
    for (const value of [
      null, "https://localhost:3100", "http://localhost:3101", "http://localhost:3100/",
      "http://localhost.example.com", "http://localhost:99999", "http://127.0.0.1:3100",
    ]) {
      expect(localOrigin(value, host)).toBe(false);
    }
    expect(localOrigin("http://example.com", "example.com")).toBe(false);
    expect(localOrigin(origin, null)).toBe(false);
  });

  it("exchanges the one-use code with S256 PKCE and verifies identity against the issued client", async () => {
    const { authorize, params, state, nonce, callback, binding } = await start();
    expect(authorize.origin + authorize.pathname).toBe(issuer + "/api/accounts/authorize");
    expect(Object.fromEntries(params)).toMatchObject({
      client_id: "dynamic_agent_client", ext_agent_host_id: expect.stringMatching(/^urn:uuid:/),
      agent_name_hint: "BJJ Notes", response_type: "code", code_challenge_method: "S256",
      redirect_uri: "http://" + loopback + "/auth/callback", resource,
    });
    expect(params.get("scope")?.split(" ")).toEqual(expect.arrayContaining([
      "openid", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct",
    ]));
    expect(new Set([state, nonce, binding]).size).toBe(3);
    expect(params.has("code_verifier")).toBe(false);
    expect(authorize.href).not.toContain(binding);
    expect(await receiveCode(callback, loopback)).toBe(origin + "/api/coach/connect?state=" + state);
    expect(request).not.toHaveBeenCalled();
    authorizeToken(nonce);
    expect(await finishSignIn(state, binding, host)).toEqual({ origin, status: "welcome" });
    expect(request.mock.calls[0][0]).toBe(issuer + "/api/accounts/oauth/token");
    const form = body(0);
    expect(form).toMatchObject({
      client_id: client, grant_type: "authorization_code", redirect_uri: params.get("redirect_uri"),
      code: "test-code", resource,
    });
    expect(createHash("sha256").update(form.code_verifier).digest("base64url")).toBe(params.get("code_challenge"));
    expect(sandbox.verify).toHaveBeenCalledWith(token.id_token, issuer + "/.well-known/jwks.json", {
      issuer, audience: client, requiredClaims: ["sub", "exp", "nonce"],
    });
    const status = await providerStatus();
    const id = status.accounts[0].id;
    expect(status).toEqual({
      hasKey: false, accounts: [{ id, name: "student@example.invalid · 1", active: true, connected: true }],
    });
    expect(await getPlanToken(id)).toBe(token.access_token);
    await expect(finishSignIn(state, binding, host)).rejects.toThrow("Invalid sign-in");
    expect(request).toHaveBeenCalledTimes(1);
    const directory = join(sandbox.home, ".config", "bjj-notes");
    const [installation] = await readdir(directory);
    expect((await stat(join(directory, installation, "accounts.json"))).mode & 0o777).toBe(0o600);
  });

  it("requires the original state, callback host, cookie binding, browser host and unexpired request", async () => {
    const { callback, state, binding } = await start();
    await expect(receiveCode(new URLSearchParams({ state: "wrong" }), loopback)).rejects.toThrow("Unexpected callback");
    await expect(receiveCode(callback, host)).rejects.toThrow("Unexpected callback");
    await expect(finishSignIn(state, binding, host)).rejects.toThrow("Invalid sign-in");
    await receiveCode(callback, loopback);
    await expect(receiveCode(callback, loopback)).rejects.toThrow("Unexpected callback");
    await expect(finishSignIn("wrong", binding, host)).rejects.toThrow("Invalid sign-in");
    await expect(finishSignIn(state, "wrong", host)).rejects.toThrow("Invalid sign-in");
    await expect(finishSignIn(state, binding, loopback)).rejects.toThrow("Invalid sign-in");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601_000);
    await expect(finishSignIn(state, binding, host)).rejects.toThrow("Invalid sign-in");
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["error", "access_denied"], ["code", ""], ["client_id", ""], ["client_id", "dynamic_agent_client"],
  ])("clears a rejected callback (%s = %s) without exchanging it", async (field, value) => {
    const { callback } = await start();
    callback.set(field, value);
    expect(await receiveCode(callback, loopback)).toBe(origin + "/train?tab=coach&connection=failed");
    await expect(receiveCode(callback, loopback)).rejects.toThrow("Unexpected callback");
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["denied", "scope", "refresh", "nonce", "signature"])("discards an invalid token exchange (%s)", async (reason) => {
    const { callback, state, binding, nonce } = await start();
    await receiveCode(callback, loopback);
    request.mockResolvedValueOnce(Response.json({
      ...token, scope: reason === "scope" ? "openid" : token.scope,
      refresh_token: reason === "refresh" ? undefined : token.refresh_token,
    }, { status: reason === "denied" ? 400 : 200 }));
    if (reason === "signature") sandbox.verify.mockRejectedValueOnce(new Error("Invalid identity"));
    else sandbox.verify.mockResolvedValueOnce({ payload: { nonce: reason === "nonce" ? "wrong" : nonce, sub: "student" } });
    expect(await finishSignIn(state, binding, host)).toEqual({ origin, status: "failed" });
    expect((await providerStatus()).accounts).toEqual([]);
    await expect(finishSignIn(state, binding, host)).rejects.toThrow("Invalid sign-in");
  });
});

describe("local ChatGPT account lifecycle", () => {
  it("only returns tokens for the active registration and rejects unknown accounts", async () => {
    const first = await connect();
    const second = await connect("second-client");
    await expect(getPlanToken(first)).rejects.toThrow("Sign in again");
    expect(await getPlanToken(second)).toBe("second-client-access");
    await selectAccount(first);
    expect(await getPlanToken(first)).toBe(client + "-access");
    await expect(getPlanToken(second)).rejects.toThrow("Sign in again");
    await expect(beginSignIn(origin, "unknown")).rejects.toThrow("Invalid registration");
  });

  it("refreshes once for concurrent readers, honors rotation, and revokes the latest token on sign-out", async () => {
    // Keep the real clock for file-lock timestamps. A short lifetime triggers the refresh margin.
    const id = await connect(client, 30);
    request.mockResolvedValueOnce(Response.json({
      token_type: "bearer", access_token: "renewed", refresh_token: "rotated", expires_in: 3600,
    }));
    expect(await Promise.all([getPlanToken(id), getPlanToken(id)])).toEqual(["renewed", "renewed"]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(body(1)).toEqual({
      grant_type: "refresh_token", refresh_token: token.refresh_token, client_id: client, resource,
    });
    request.mockResolvedValueOnce(Response.json({ revocation_endpoint: issuer + "/revoke" }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect(await disconnect(id)).toBe(true);
    expect(request.mock.calls[2][0]).toBe(issuer + "/.well-known/openid-configuration");
    expect(request.mock.calls[3][0]).toBe(issuer + "/revoke");
    expect(body(3)).toEqual({ token: "rotated", client_id: client, token_type_hint: "refresh_token" });
    expect((await providerStatus()).accounts[0]).toMatchObject({ id, active: false, connected: false });
    await expect(getPlanToken(id)).rejects.toThrow("Sign in again");
    await expect(selectAccount(id)).rejects.toThrow("Sign in again");
  });

  it("does not return an expired token after a failed refresh", async () => {
    const id = await connect();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_610_000);
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(getPlanToken(id)).rejects.toThrow("Authorization failed");
  });

  it("signs out locally on unsafe revocation discovery and reconnects only the same client and subject", async () => {
    const id = await connect();
    request.mockResolvedValueOnce(Response.json({ revocation_endpoint: "https://example.invalid/revoke" }));
    expect(await disconnect(id)).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    const mismatch = await start(id, "different-client");
    expect(mismatch.params.get("client_id")).toBe(client);
    expect(mismatch.params.has("agent_name_hint")).toBe(false);
    expect(await receiveCode(mismatch.callback, loopback)).toContain("connection=failed");
    const other = await start(id);
    await receiveCode(other.callback, loopback);
    authorizeToken(other.nonce, "someone-else");
    expect((await finishSignIn(other.state, other.binding, host)).status).toBe("failed");
    await expect(getPlanToken(id)).rejects.toThrow("Sign in again");
    const reconnect = await start(id);
    reconnect.callback.delete("client_id");
    await receiveCode(reconnect.callback, loopback);
    authorizeToken(reconnect.nonce);
    expect((await finishSignIn(reconnect.state, reconnect.binding, host)).status).toBe("connected");
    expect(body(3).client_id).toBe(client);
    expect((await providerStatus()).accounts).toHaveLength(1);
    expect(await getPlanToken(id)).toBe(token.access_token);
  });
});
