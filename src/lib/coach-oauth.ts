import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";

export const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks.json"));
const dynamic = "dynamic_agent_client";
const scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const random = () => randomBytes(32).toString("base64url");
export const digest = (s: string) => createHash("sha256").update(s).digest("base64url");

export type Credentials = {
  access: string;
  refresh: string;
  expires: number;
  scope: string;
  idToken: string;
};
export type Attempt = {
  state: string;
  nonce: string;
  verifier: string;
  redirect: string;
  expires: number;
};

export function localOrigin(value: string | null, host: string | null) {
  if (!value || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(value)) return false;
  try {
    return new URL(value).host === host;
  } catch {
    return false;
  }
}

export function prepareAuthorization(origin: string, hostId: string, client?: string, nonce = random()) {
  if (!localOrigin(origin, new URL(origin).host)) throw new Error("Loopback sign-in required");
  const callback = new URL("/auth/callback", origin);
  callback.hostname = "127.0.0.1";
  const pending: Attempt = {
    state: random(),
    nonce,
    verifier: random(),
    redirect: callback.href,
    expires: Date.now() + 600_000,
  };
  const params = new URLSearchParams({
    client_id: client ?? dynamic,
    ext_agent_host_id: hostId,
    response_type: "code",
    redirect_uri: pending.redirect,
    scope,
    resource,
    state: pending.state,
    nonce: pending.nonce,
    code_challenge_method: "S256",
    code_challenge: digest(pending.verifier),
  });
  if (!client) params.set("agent_name_hint", "BJJ Notes");
  return { url: issuer + "/api/accounts/authorize?" + params, pending };
}

export function authorizationCode(params: URLSearchParams, pending: Attempt, registeredClient?: string) {
  if (
    params.getAll("state").length !== 1 ||
    pending.state !== params.get("state") ||
    pending.expires <= Date.now()
  )
    throw new Error("Unexpected callback");
  const client = params.get("client_id") ?? registeredClient;
  const code = params.get("code");
  if (
    params.has("error") ||
    !client ||
    client === dynamic ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(client) ||
    (registeredClient && registeredClient !== client) ||
    !code ||
    code.length > 4096 ||
    params.getAll("code").length !== 1 ||
    params.getAll("client_id").length > 1
  )
    return null;
  return { code, client };
}

export async function exchange(client: string, form: Record<string, string>, previous?: Credentials) {
  const response = await fetch(issuer + "/api/accounts/oauth/token", {
    method: "POST",
    body: new URLSearchParams({ ...form, client_id: client, resource }),
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new Error("Authorization failed");
  const body = z
    .object({
      token_type: z.string(),
      scope: z.string().optional(),
      id_token: z.string().optional(),
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: z.number().positive(),
    })
    .parse(await response.json());
  const granted = body.scope ?? previous?.scope ?? "";
  const refresh = body.refresh_token ?? previous?.refresh;
  if (
    !refresh ||
    body.token_type.toLowerCase() !== "bearer" ||
    !granted.split(/\s+/).includes("chatgpt.tokens.use.direct")
  )
    throw new Error("Plan usage not authorized");
  return {
    access: body.access_token,
    refresh,
    expires: Date.now() + body.expires_in * 1000,
    scope: granted,
    idToken: body.id_token ?? previous?.idToken ?? "",
  };
}

export async function verifyIdentity(idToken: string, client: string, nonce: string) {
  const { payload } = await jwtVerify(idToken, keys, {
    issuer,
    audience: client,
    requiredClaims: ["sub", "exp", "nonce"],
  });
  if (payload.nonce !== nonce || !payload.sub) throw new Error("Invalid identity");
  return { subject: payload.sub, email: typeof payload.email === "string" ? payload.email : "" };
}

export async function redeem(pending: Attempt, result: { client: string; code: string }) {
  if (pending.expires <= Date.now()) throw new Error("Sign-in expired");
  const tokens = await exchange(result.client, {
    grant_type: "authorization_code",
    code: result.code,
    code_verifier: pending.verifier,
    redirect_uri: pending.redirect,
  });
  const identity = await verifyIdentity(tokens.idToken, result.client, pending.nonce);
  return { tokens, identity };
}
