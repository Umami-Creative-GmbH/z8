import type { Metadata } from "next";
import NotificationsPageClient from "./page-client";

export const metadata: Metadata = {
	title: "Notification setup | offdot.time",
	description: "Configure notification preferences for your offdot.time workspace onboarding.",
};

export default function NotificationsPage() {
	return <NotificationsPageClient />;
}
