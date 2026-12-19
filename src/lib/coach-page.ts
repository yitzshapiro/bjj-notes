import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireAuth } from "./auth-guard";
import { providerStatus } from "./coach-auth";

export async function loadCoachSettings() {
  await requireAuth().catch(() => redirect("/"));
  const status = await providerStatus().catch(() => ({
    accounts: [],
    hasKey: Boolean(process.env.OPENAI_API_KEY?.trim()),
  }));
  const mode = (await cookies()).get("bjj-coach-mode")?.value;
  return { status, mode };
}
