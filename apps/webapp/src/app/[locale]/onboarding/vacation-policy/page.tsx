import type { Metadata } from "next";
import VacationPolicyPageClient from "./page-client";

export const metadata: Metadata = {
	title: "Vacation policy setup | offdot.time",
	description: "Configure vacation policy defaults for absence tracking in offdot.time.",
};

export default function VacationPolicyPage() {
	return <VacationPolicyPageClient />;
}
