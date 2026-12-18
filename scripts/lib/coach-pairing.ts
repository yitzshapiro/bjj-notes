import { z } from "zod";
import { authorizationCode, prepareAuthorization, redeem } from "../../src/lib/coach-oauth";

// The SSH channel carries public registration metadata to the laptop and exactly
// one freshly issued grant back. The laptop never reads either host's token file.
const clientId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,256}$/)
  .refine((id) => id !== "dynamic_agent_client");
export const challengeSchema = z.strictObject({
  version: z.literal(1),
  host: z.string().regex(/^urn:uuid:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  client: clientId.nullable(),
});
export const grantSchema = z.strictObject({
  client: clientId,
  tokens: z.strictObject({
    access: z.string().min(1).max(32768),
    refresh: z.string().min(1).max(32768),
    idToken: z.string().min(1).max(32768),
    scope: z
      .string()
      .max(2048)
      .refine((value) => value.split(/\s+/).includes("chatgpt.tokens.use.direct")),
    expires: z.number().positive(),
  }),
});
export type Challenge = z.infer<typeof challengeSchema>;
export type Grant = z.infer<typeof grantSchema>;

export function prepareForVps(origin: string, metadata: unknown) {
  const challenge = challengeSchema.parse(metadata);
  const { url, pending } = prepareAuthorization(
    origin,
    challenge.host,
    challenge.client ?? undefined,
    challenge.nonce,
  );
  let consumed = false;
  return {
    url,
    async complete(params: URLSearchParams): Promise<Grant> {
      if (consumed) throw new Error("Already used");
      const result = authorizationCode(params, pending, challenge.client ?? undefined);
      consumed = true;
      if (!result) throw new Error("Authorization declined");
      const { tokens } = await redeem(pending, result);
      return grantSchema.parse({ client: result.client, tokens });
    },
  };
}
