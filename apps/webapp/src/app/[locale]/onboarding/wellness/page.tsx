import type { Metadata } from "next";
import WellnessPageClient from "./page-client";

export const metadata: Metadata = {
	title: "Wellness setup | offdot.time",
	description: "Set wellness preferences for reminders and healthy work routines in offdot.time.",
};

export default function WellnessPage() {
	return <WellnessPageClient />;
}
