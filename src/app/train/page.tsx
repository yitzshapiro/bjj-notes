import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { Suspense } from "react";
import { TrainingClient } from "@/components/training-client";
import { requireAuth } from "@/lib/auth-guard";
import { providerStatus } from "@/lib/coach-auth";

export const metadata = { title: "Training" };
export default async function TrainingPage() {
  await requireAuth().catch(() => redirect("/"));
  const status = await providerStatus().catch(() => ({
    accounts: [],
    hasKey: Boolean(process.env.OPENAI_API_KEY?.trim()),
  }));
  const mode = (await cookies()).get("bjj-coach-mode")?.value;
  return (
    <Suspense>
      <TrainingClient status={status} mode={mode} />
    </Suspense>
  );
}
