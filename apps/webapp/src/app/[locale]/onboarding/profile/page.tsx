import type { Metadata } from "next";
import ProfilePageClient from "./page-client";

export const metadata: Metadata = {
	title: "Profile setup | offdot.time",
	description: "Complete your personal profile details for your offdot.time workspace.",
};

export default function ProfilePage() {
	return <ProfilePageClient />;
}
