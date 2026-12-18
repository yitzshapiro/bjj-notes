import { z } from "zod";
const baseURL = "https://api.openai.com/v1";

// Validate plan access without sending a prompt or consuming generation quota.
export async function planModel(key: string) {
  const response = await fetch(baseURL + "/models", {
    headers: { Authorization: "Bearer " + key },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error();
  const { models } = z
    .object({ models: z.array(z.object({ slug: z.string(), visibility: z.string().optional() })) })
    .parse(await response.json());
  const visible = models.filter((m) => m.visibility === "list");
  const model = visible.find((m) => m.slug === process.env.OPENAI_MODEL?.trim()) ?? visible[0];
  if (!model?.slug) throw new Error("No visible ChatGPT models");
  return model.slug;
}
