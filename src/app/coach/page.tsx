import { Suspense } from "react";
import { CoachPanel } from "@/components/coach-panel";
import { loadCoachSettings } from "@/lib/coach-page";

export const metadata = { title: "Coach" };

export default async function CoachPage() {
  const settings = await loadCoachSettings();
  return (
    <Suspense>
      <CoachPanel {...settings} />
    </Suspense>
  );
}
