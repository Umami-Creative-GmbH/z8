/**
 * The statutory domains of the unified Reviews inbox (#1994). Client-safe: no server imports.
 * JArbSchG youth protection and BBiG apprentice release share one domain; adult ArbZG § 11 Sunday
 * and holiday rest and the § 3 ArbZG working-time average (#2128) each have their own.
 */
import type { StatutoryDomain } from "./threshold-catalog";

export const statutoryReviewDomains = [
	"minijob",
	"short_term",
	"working_student",
	"on_call",
	"youth_apprentice",
	"sunday_holiday_rest",
	"arbzg_working_time",
] as const;
export type StatutoryReviewDomain = (typeof statutoryReviewDomains)[number];

export function isStatutoryReviewDomain(value: string): value is StatutoryReviewDomain {
	return (statutoryReviewDomains as readonly string[]).includes(value);
}

export function statutoryReviewDomainOf(domain: StatutoryDomain): StatutoryReviewDomain {
	switch (domain) {
		case "minijob":
		case "short_term":
		case "working_student":
		case "on_call":
		case "sunday_holiday_rest":
		case "arbzg_working_time":
			return domain;
		case "youth_protection":
		case "apprenticeship":
			return "youth_apprentice";
	}
}
