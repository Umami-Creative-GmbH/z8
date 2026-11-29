/**
 * The adult ArbZG § 11 Sunday and holiday rest monitor (#2059). One monitor, two projections:
 *
 * - **Scheduling** (`contributor.ts`) judges recorded work plus draft and published shifts and
 *   Staffing's proposals; the judged schedule is the roster that covers its future days.
 * - **Review inbox** (`views.ts`) judges recorded work and published shifts only (drafts never
 *   count), for the whole roster, so unscheduled Sunday work is caught; the roster covers future
 *   days up to the organization's last published shift.
 *
 * Today it judges the annual free-Sunday minimum (§ 11 Abs. 1 ArbZG, #2123) for every calendar
 * year the judged window touches, over the whole year, not just the window. Replacement rest days
 * (#2124), § 12 collective arrangements (#2125) and § 11 Abs. 4 adjacency (#2126) extend it here.
 *
 * Findings are advisory: they never set `blocksPublication`. They carry days only, never wages, and
 * an org admin can acknowledge them with a reason (`arbzg_sunday_rest_review`), which documents a
 * review and never counts as a free Sunday.
 */
import type { EffectiveContractOnDay } from "@/lib/contracts/types";
import { type Instant, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { shiftInterval } from "@/lib/scheduling/shift-occasion";
import {
	loadStatutoryAcknowledgementStates,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { employeeProposedShifts } from "../employee-time";
import {
	type StatutoryFinding,
	type StatutoryFindingAcknowledgement,
	statutoryFindingId,
} from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import { DEFAULT_STATUTORY_PREFERENCES, type StatutoryPreferences } from "../preferences";
import type { StatutoryProposedShift } from "../scheduling/contributor";
import type { StatutoryThresholdTable } from "../thresholds";
import { isMinorOn } from "../youth/age";
import { type AnnualSundayJudgement, judgeAnnualFreeSundays, sundaysOfYear } from "./annual";
import { type SundayRestPlannedShift, sundayRestDays } from "./days";
import {
	type SundayRestDocumentedReview,
	sundayRestAcknowledgementStatus,
} from "./documented-review";
import { loadSundayRestFacts, type SundayRestReader, type SundayRestShiftStatus } from "./facts";

export const sundayRestFindingKinds = ["arbzg_free_sundays_annual"] as const;
export type SundayRestFindingKind = (typeof sundayRestFindingKinds)[number];
export type SundayRestFinding = StatutoryFinding<SundayRestFindingKind>;

export function isSundayRestFindingKind(kind: string): kind is SundayRestFindingKind {
	return (sundayRestFindingKinds as readonly string[]).includes(kind);
}

const ANNUAL_REFERENCE = "§ 11 Abs. 1 ArbZG";

export interface SundayRestEvaluationRequest {
	readonly organizationId: string;
	/** Organization calendar timezone: shifts, "today" and the calendar year. */
	readonly timezone: string;
	/** Organization-local days judged, `[start, endExclusive)`: every calendar year they touch. */
	readonly window: { readonly start: string; readonly endExclusive: string };
	readonly employeeIds: readonly string[];
	/** Scheduling: draft and published. Review inbox: published only. */
	readonly shiftStatuses: readonly SundayRestShiftStatus[];
	/**
	 * Organization-local days from today on that a roster covers, `[start, endExclusive)`: a future
	 * day without work is free there and unknown elsewhere.
	 */
	readonly coveredFuture: { readonly start: string; readonly endExclusive: string };
	readonly proposedShifts?: readonly StatutoryProposedShift[];
	readonly replacesShiftId?: string | null;
	readonly excludedShiftIds?: readonly string[];
	readonly preferences?: StatutoryPreferences;
	readonly now: Instant;
}

/**
 * Whether the employee is judged on `day`: an adult employee under the ArbZG. Not an External
 * Contractor day, not outside the employment, not `executive_exempt` (§ 18 Abs. 1 Nr. 1 ArbZG) and
 * not a minor (JArbSchG judges minors' Sundays, also before an 18th birthday within the year).
 */
export function isSundayRestCovered(
	contract: EffectiveContractOnDay | undefined,
	birthday: PlainDate | null,
	day: PlainDate,
): boolean {
	return (
		contract !== undefined &&
		contract.isEmployedOnDay &&
		contract.engagementKind === "employee" &&
		contract.arbzgScope !== "executive_exempt" &&
		!isMinorOn(birthday, day)
	);
}

/** The free Sundays per calendar year that apply on `sunday`: the statutory baseline. */
function annualMinimumOn(thresholds: StatutoryThresholdTable, sunday: PlainDate): number | null {
	return thresholds.valueOn("de_arbzg_min_free_sundays_per_year", sunday.toString());
}

function yearsOf(window: SundayRestEvaluationRequest["window"]): number[] {
	const first = parsePlainDate(window.start).year;
	const last = parsePlainDate(window.endExclusive).subtract({ days: 1 }).year;
	const years: number[] = [];
	for (let year = first; year <= last; year += 1) years.push(year);
	return years;
}

interface Base {
	readonly organizationId: string;
	readonly employeeId: string;
}

function annualFinding(base: Base, judgement: AnnualSundayJudgement): SundayRestFinding | null {
	if (!judgement.severity) return null;
	const subjectKey = String(judgement.year);
	const kind = "arbzg_free_sundays_annual";
	return {
		id: statutoryFindingId(kind, base.employeeId, subjectKey),
		organizationId: base.organizationId,
		employeeId: base.employeeId,
		domain: "sunday_holiday_rest",
		kind,
		severity: judgement.severity,
		subjectKey,
		periodStart: `${judgement.year}-01-01`,
		periodEnd: `${judgement.year + 1}-01-01`,
		legalReference: ANNUAL_REFERENCE,
		// `used` worked Sundays against `limit`, the Sundays that may be worked so that the
		// required free Sundays stay reachable.
		summary: {
			tier: judgement.tier,
			usedPercent: judgement.usedPercent,
			used: { unit: "days", value: judgement.workedSundays },
			limit: { unit: "days", value: judgement.workableSundays },
			remaining: {
				unit: "days",
				value: Math.max(0, judgement.workableSundays - judgement.workedSundays),
			},
		},
		adminDetail: {
			facts: {
				requiredFreeSundays: judgement.requiredFreeSundays,
				coveredSundays: judgement.coveredSundays,
				sundaysInYear: judgement.sundaysInYear,
				freeSundays: judgement.freeSundays,
				unknownSundays: judgement.unknownSundays,
			},
		},
		// What the decision rests on: which Sundays are worked, of how many covered, against which
		// minimum. Not `now`, and not which Sundays are still unknown: a roster covering them with
		// free days changes nothing documented. Fewer worked Sundays change it too, but leave the
		// acknowledgement current (`sundayRestAcknowledgementStatus`). Scheduling also counts draft
		// shifts and proposals as worked, so a Sunday planned there is new evidence: an
		// acknowledgement given in the review inbox (published shifts only) shows stale in
		// Scheduling until it is documented again.
		inputFingerprint: statutoryInputFingerprint({
			kind,
			employeeId: base.employeeId,
			year: judgement.year,
			coveredSundays: judgement.coveredSundays,
			requiredFreeSundays: judgement.requiredFreeSundays,
			worked: judgement.worked.map(String),
		}),
		acknowledgementKind: "arbzg_sunday_rest_review",
		provisional: judgement.provisional,
		evidence: judgement.evidence,
	};
}

function proposedPlans(
	proposals: readonly StatutoryProposedShift[],
	timezone: string,
): SundayRestPlannedShift[] {
	return proposals.map((proposal) => ({
		id: null,
		...shiftInterval(
			{
				date: parsePlainDate(proposal.date),
				startTime: proposal.startTime,
				endTime: proposal.endTime,
			},
			timezone,
		),
	}));
}

/** A finding with the figures an acknowledgement of it documents. */
export interface JudgedSundayRestFinding {
	readonly finding: SundayRestFinding;
	readonly review: SundayRestDocumentedReview;
}

/**
 * The monitor's findings with their acknowledgement state, judged beyond the fingerprint
 * (`sundayRestAcknowledgementStatus`), so Scheduling, Staffing and the review inbox all agree.
 */
export async function evaluateSundayRestFindings(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
): Promise<SundayRestFinding[]> {
	const judged = await judgeSundayRestFindings(db, request);
	const states = await loadStatutoryAcknowledgementStates(db, {
		organizationId: request.organizationId,
		subjects: judged.flatMap(({ finding }) => {
			const subject = statutoryAcknowledgementSubjectOf(finding);
			return subject ? [{ ...subject, inputFingerprint: finding.inputFingerprint }] : [];
		}),
	});
	return judged.map(({ finding, review }) => {
		const subject = statutoryAcknowledgementSubjectOf(finding);
		if (!subject) return finding;
		const state = states.get(subject);
		const acknowledgement: StatutoryFindingAcknowledgement = {
			status: sundayRestAcknowledgementStatus(review, state),
			acknowledgedAt: state.latest?.acknowledgedAt ?? null,
			acknowledgedBy: state.latest?.acknowledgedBy ?? null,
			reason: state.latest?.reason ?? null,
		};
		return { ...finding, acknowledgement };
	});
}

/** The monitor's findings, without acknowledgement states. */
export async function judgeSundayRestFindings(
	db: SundayRestReader,
	request: SundayRestEvaluationRequest,
): Promise<JudgedSundayRestFinding[]> {
	if (request.employeeIds.length === 0) return [];
	const years = yearsOf(request.window);
	const first = years[0] as number;
	const last = years.at(-1) as number;
	const sundays = years.flatMap(sundaysOfYear);
	const facts = await loadSundayRestFacts(db, {
		organizationId: request.organizationId,
		timezone: request.timezone,
		employeeIds: request.employeeIds,
		from: `${first}-01-01`,
		until: `${last + 1}-01-01`,
		contractDates: sundays.map(String),
		shiftStatuses: request.shiftStatuses,
		replacesShiftId: request.replacesShiftId ?? null,
		excludedShiftIds: request.excludedShiftIds,
	});
	const tiers = request.preferences ?? DEFAULT_STATUTORY_PREFERENCES;

	const findings: JudgedSundayRestFinding[] = [];
	for (const employeeId of facts.employeeIds) {
		const contracts = facts.contracts.get(employeeId);
		const birthday = facts.birthdays.get(employeeId) ?? null;
		const proposals = employeeProposedShifts(
			facts.employeeTime,
			(request.proposedShifts ?? []).filter((proposal) => proposal.employeeId === employeeId),
			request.timezone,
		);
		const days = sundayRestDays({
			work: facts.workByEmployee.get(employeeId) ?? [],
			shifts: [
				...(facts.shiftsByEmployee.get(employeeId) ?? []),
				...proposedPlans(proposals, request.timezone),
			],
			now: request.now,
			timezone: request.timezone,
			coveredFuture: request.coveredFuture,
		});
		const base = { organizationId: request.organizationId, employeeId };
		for (const year of years) {
			const judgement = judgeAnnualFreeSundays({
				year,
				tiers,
				sundayOn: (sunday) =>
					isSundayRestCovered(contracts?.get(sunday.toString()), birthday, sunday)
						? {
								minimum: annualMinimumOn(facts.thresholds, sunday),
								status: days.statusOn(sunday),
							}
						: null,
			});
			const finding = judgement ? annualFinding(base, judgement) : null;
			if (judgement && finding) {
				findings.push({
					finding,
					review: {
						workedSundayDates: judgement.worked.map(String),
						coveredSundays: judgement.coveredSundays,
						requiredFreeSundays: judgement.requiredFreeSundays,
					},
				});
			}
		}
	}
	return findings;
}
