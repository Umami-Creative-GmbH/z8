import type { Metadata } from "next";
import CompletePageClient from "./page-client";

export const metadata: Metadata = {
	title: "Onboarding complete | offdot.time",
	description: "Finish offdot.time onboarding and continue to your workspace.",
};

export default function CompletePage() {
	return <CompletePageClient />;
}
