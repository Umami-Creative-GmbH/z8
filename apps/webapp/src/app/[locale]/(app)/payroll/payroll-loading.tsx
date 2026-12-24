"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { NeutralPageLoading } from "@/components/shells/neutral-page-loading";

/** Stands in for every payroll route. Only the payroll page itself is wide. */
export function PayrollLoading() {
	return useSelectedLayoutSegment() === "work-balances" ? (
		<NeutralPageLoading />
	) : (
		<NeutralPageLoading frame="page-wide" />
	);
}
