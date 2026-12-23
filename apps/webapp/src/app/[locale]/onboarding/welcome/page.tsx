import type { Metadata } from "next";
import { WelcomePageClient } from "./page-client";

export const metadata: Metadata = {
	title: "Welcome | offdot.time",
	description: "Start onboarding and set up your offdot.time workspace.",
};

export default function WelcomePage() {
	return <WelcomePageClient />;
}
