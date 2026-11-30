/**
 * Statutory acknowledgement kinds, stored as `contract_review_acknowledgement.review_kind`.
 * Each Milestone 2 monitor owns its kinds; add a kind here (one line, plus its domain) when a
 * monitor needs a new documented decision.
 */
import type { StatutoryDomain } from "./threshold-catalog";

export const statutoryAcknowledgementKindDomains = {
	/** #1989: one of up to two unforeseeable Minijob exceedance months (≤ 2× cap) in 12 months. */
	minijob_unforeseeable_exceedance: "minijob",
	/** #1990: employer verified Berufsmäßigkeit after short-term earnings exceeded the Minijob cap. */
	short_term_berufsmaessigkeit_verified: "short_term",
	/** #1991: a reviewed working-student week above 20 h. */
	working_student_over_20h_week: "working_student",
	/** #1992: employee voluntarily agreed to a call-in with less than 4 full days' notice. */
	on_call_short_notice_agreement: "on_call",
	/** #2134: employee voluntarily agreed to a published call outside the on-call frame. */
	on_call_outside_frame_agreement: "on_call",
	/** #1993: a configured JArbSchG statutory sector exception (night, weekend, holiday work). */
	jarbschg_sector_exception: "youth_protection",
	/** #2022: a reviewed minor contractor engagement (§ 1 Abs. 1 Nr. 3 JArbSchG). */
	jarbschg_minor_contractor_review: "youth_protection",
	/** #2119: work from 20:00 to 22:00 under § 28 MuSchG; recorded by `maternity/evening-exception-review.ts`. */
	maternity_evening_exception: "maternity_protection",
	/** #2120: Sunday and public-holiday work under § 6 Abs. 1 MuSchG; recorded by `maternity/sunday-holiday-exception-review.ts`. */
	maternity_sunday_holiday_exception: "maternity_protection",
	/** #2123: an org admin reviewed an adult's ArbZG § 11 Sunday rest finding (never compensation). */
	arbzg_sunday_rest_review: "sunday_holiday_rest",
	/** #2128: a reviewed ISO week whose § 3 ArbZG averaging window exceeds 8 hours per Werktag. */
	arbzg_working_time_average_review: "arbzg_working_time",
} as const satisfies Record<string, StatutoryDomain>;

export type StatutoryAcknowledgementKind = keyof typeof statutoryAcknowledgementKindDomains;

export const statutoryAcknowledgementKinds = Object.keys(
	statutoryAcknowledgementKindDomains,
) as StatutoryAcknowledgementKind[];

export function isStatutoryAcknowledgementKind(
	value: string,
): value is StatutoryAcknowledgementKind {
	return Object.hasOwn(statutoryAcknowledgementKindDomains, value);
}

/** The kinds erased with an employee's maternity protection data (#2122; the guard of migration 0380 names them too). */
export const maternityAcknowledgementKinds = (
	Object.keys(statutoryAcknowledgementKindDomains) as StatutoryAcknowledgementKind[]
).filter((kind) => statutoryAcknowledgementKindDomains[kind] === "maternity_protection");
