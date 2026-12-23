import type { Metadata } from "next";
import WorkTemplatesPageClient from "./page-client";

export const metadata: Metadata = {
	title: "Work templates setup | offdot.time",
	description: "Create work templates for consistent schedules and time tracking.",
};

export default function WorkTemplatesPage() {
	return <WorkTemplatesPageClient />;
}
