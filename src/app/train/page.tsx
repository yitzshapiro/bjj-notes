import { redirect } from "next/navigation";
import { Suspense } from "react";
import { TrainingClient } from "@/components/training-client";
import { loadCoachSettings } from "@/lib/coach-page";

export const metadata = { title: "Training" };
type Params = Record<string, string | string[] | undefined>;

export default async function TrainingPage({ searchParams }: { searchParams: Promise<Params> }) {
  const settings = await loadCoachSettings();
  // Keep existing links from saved training pages and OAuth callbacks working.
  const { tab, ask, connection } = await searchParams;
  if (tab === "coach" || (typeof ask === "string" && ask)) {
    const query = new URLSearchParams();
    if (typeof ask === "string" && ask) query.set("ask", ask.slice(0, 800));
    if (typeof connection === "string" && ["welcome", "failed", "connected"].includes(connection))
      query.set("connection", connection);
    redirect(query.size ? `/coach?${query}` : "/coach");
  }
  return (
    <Suspense>
      <TrainingClient {...settings} />
    </Suspense>
  );
}
