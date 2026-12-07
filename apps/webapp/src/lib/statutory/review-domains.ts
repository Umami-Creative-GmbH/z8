/**
 * The statutory domains of the unified Reviews inbox (#1994). Client-safe: no server imports.
 * JArbSchG youth protection and BBiG apprentice release share one domain; maternity protection
 * (MuSchG, #2058), adult ArbZG § 11 Sunday and holiday rest (#2059) and the § 3 ArbZG working-time
 * average (#2128) each have their own.
 */
import type { StatutoryDomain } from "./threshold-catalog";

export const statutoryReviewDomains = [
	"minijob",
	"short_term",
	"working_student",
	"on_call",
	"youth_apprentice",
	// #2058: MuSchG detail for org admins only; everyone else reads a neutral work restriction.
	"maternity_protection",
	"sunday_holiday_rest",
	"arbzg_working_time",
] as const;
export type StatutoryReviewDomain = (typeof statutoryReviewDomains)[number];

/**
 * The domains Reviews & Conflicts reads through the inbox's page action. The other sections still
 * load their own lists, until #2227 (on-call, working student).
 */
export const statutoryReviewPageDomains = [
	"minijob",
	"short_term",
	"youth_apprentice",
	"maternity_protection",
	"sunday_holiday_rest",
	"arbzg_working_time",
] as const satisfies readonly StatutoryReviewDomain[];
export type StatutoryReviewPageDomain = (typeof statutoryReviewPageDomains)[number];

/** The domains with limits to act on: findings only the monitor reports (`listed: "monitor"`). */
export const statutoryLimitDomains = [
	"minijob",
	"short_term",
	"youth_apprentice",
	"maternity_protection",
] as const satisfies readonly StatutoryReviewPageDomain[];

export function isStatutoryReviewDomain(value: string): value is StatutoryReviewDomain {
	return (statutoryReviewDomains as readonly string[]).includes(value);
}

export function statutoryReviewDomainOf(
	domain: StatutoryDomain | "work_restriction",
): StatutoryReviewDomain {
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
		// A neutral work restriction's detail is maternity protection's, for org admins only.
		case "maternity_protection":
		case "work_restriction":
			return "maternity_protection";
	}
}
