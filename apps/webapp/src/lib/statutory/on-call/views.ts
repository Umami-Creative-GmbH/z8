/**
 * Read models for the § 12 TzBfG on-call surfaces (#1992): the review list's findings and how
 * Reviews & Conflicts shows them (org admins), the per-employee status (Employee Detail, the
 * employee's own profile, Absences) and the payroll preparation list. Everything here is minutes and
 * days only; findings are redacted for the restricted audience before they leave the server.
 */
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { employeeEmploymentHistory, shift } from "@/db/schema";
import type { OnCallFrame } from "@/db/schema/contract-types";
import { resolveEffectiveContractOnDay } from "@/lib/contracts/resolve-contract";
import {
	comparePlainDates,
	type Instant,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";
import { ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { shiftCalendarDate } from "@/lib/scheduling/shift-date";
import { shiftInterval } from "@/lib/scheduling/shift-occasion";
import { attachAcknowledgementStates, documentedReasonOf } from "../acknowledgements";
import { employeeDisplayNames } from "../employee-display-names";
import { loadEmployeeInOrganization } from "../employee-scope";
import type { StatutoryFinding, StatutoryFindingSummary } from "../finding";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import {
	type RedactedStatutoryFinding,
	redactStatutoryFindings,
	type StatutoryAudience,
} from "../redaction";
import { statutoryReviewWindow } from "../review-window";
import {
	isOnCallAgreementFindingKind,
	type OnCallAgreementFindingKind,
	shiftIdOfSubject,
	shiftSubjectKey,
	termsIdOfSubject,
	termsSubjectKey,
} from "./finding-subject";
import { evaluateOnCallFindings, type OnCallFinding, type OnCallFindingKind } from "./monitor";
import { ON_CALL_PAYROLL_MAX_MONTHS, onCallPayrollRangeTooLong } from "./payroll-range";
import {
	earliestSickStarts,
	listOnCallReferenceEvents,
	listOnCallReferenceEventsBatch,
	type OnCallReferenceEvent,
	type OnCallReferenceMethod,
} from "./reference-period";

type Reader = Pick<DatabaseClient, "select" | "query">;

/** Days before today the review list judges; ahead it judges the planning horizon. */
export const ON_CALL_REVIEW_LOOKBACK_DAYS = 28;
/** Days before and after today the employee's status card judges. */
export const ON_CALL_STATUS_LOOKBACK_DAYS = 28;
export const ON_CALL_STATUS_LOOKAHEAD_DAYS = 28;
/** Sick leave and holidays listed on the status card: the last ~3 months up to today. */
export const ON_CALL_EVENT_LOOKBACK_DAYS = 92;

export interface OnCallTermsView {
	readonly hoursKind: "exact" | "minimum" | "maximum" | "unspecified";
	readonly weeklyMinutes: number | null;
	readonly dailyMinutes: number | null;
	/** Employer-defined frame (§ 12 Abs. 3 TzBfG) in organization wall-clock time; `[]` = not recorded. */
	readonly frame: OnCallFrame;
}

export type OnCallFindingView = OnCallFinding | RedactedStatutoryFinding<OnCallFindingKind>;

/** An on-call finding as Reviews & Conflicts shows it. */
export interface OnCallReviewDetail {
	readonly type: "on_call_finding";
	/**
	 * The employee agreement a short-notice or outside-frame call needs, and what its form submits;
	 * null for findings nobody agrees to. A draft call has one too, but is not acknowledgeable yet.
	 */
	readonly agreement: {
		readonly findingKind: OnCallAgreementFindingKind;
		readonly target: { readonly shiftId: string };
	} | null;
	/**
	 * What was judged against what is allowed: full days of notice, minutes outside the frame, a
	 * call's minutes or a week's minutes against the band. Empty for terms with no frame recorded.
	 */
	readonly figures: Pick<StatutoryFindingSummary, "tier" | "used" | "limit">;
	/**
	 * The terms period a `terms:<employment history id>` finding is about, `validUntil` exclusive
	 * (null: open-ended); null for findings on a shift, call or week.
	 */
	readonly terms: { readonly validFrom: string; readonly validUntil: string | null } | null;
	/**
	 * When the call of a short-notice or outside-frame finding starts and ends (ISO instants, read and
	 * shown in the organization timezone), to tell calls of one day apart; null for other findings.
	 */
	readonly call: OnCallReviewCall | null;
	/** Why the current acknowledgement documents the finding; null while none does. */
	readonly documentedReason: string | null;
}

export interface OnCallReviewCall {
	readonly start: string;
	readonly end: string;
	readonly timezone: string;
}

/** The terms' own dates per finding subject (`terms:<employment history id>`). */
async function termsPeriodsBySubject(
	db: Reader,
	organizationId: string,
	findings: readonly StatutoryFinding[],
): Promise<ReadonlyMap<string, OnCallReviewDetail["terms"]>> {
	const ids = findings
		.map((finding) => termsIdOfSubject(finding.subjectKey))
		.filter((id) => id !== null);
	if (ids.length === 0) return new Map();
	const rows = await db
		.select({
			id: employeeEmploymentHistory.id,
			validFrom: employeeEmploymentHistory.validFromDate,
			validUntil: employeeEmploymentHistory.validUntilDate,
		})
		.from(employeeEmploymentHistory)
		.where(
			and(
				eq(employeeEmploymentHistory.organizationId, organizationId),
				inArray(employeeEmploymentHistory.id, ids),
			),
		);
	return new Map(rows.map(({ id, ...period }) => [termsSubjectKey(id), period] as const));
}

/** The calls of findings judged per call, by subject (`shift:<id>`), in the organization's zone. */
async function callsBySubject(
	db: Reader,
	input: { readonly organizationId: string; readonly timezone: string },
	findings: readonly StatutoryFinding[],
): Promise<ReadonlyMap<string, OnCallReviewCall>> {
	const ids = [
		...new Set(
			findings.map((finding) => shiftIdOfSubject(finding.subjectKey)).filter((id) => id !== null),
		),
	];
	if (ids.length === 0) return new Map();
	const rows = await db
		.select({
			id: shift.id,
			date: shift.date,
			startTime: shift.startTime,
			endTime: shift.endTime,
		})
		.from(shift)
		.where(and(eq(shift.organizationId, input.organizationId), inArray(shift.id, ids)));
	return new Map(
		rows.map((row) => {
			const { start, end } = shiftInterval(
				{
					date: shiftCalendarDate(row.date, input.timezone),
					startTime: row.startTime,
					endTime: row.endTime,
				},
				input.timezone,
			);
			return [
				shiftSubjectKey(row.id),
				{ start: start.toString(), end: end.toString(), timezone: input.timezone },
			] as const;
		}),
	);
}

/**
 * The review list's days: from {@link ON_CALL_REVIEW_LOOKBACK_DAYS} back (finished weeks under
 * the band need them) to the end of the planning horizon, as every review list (#2195).
 */
function reviewWindow(today: PlainDate) {
	return {
		start: today.subtract({ days: ON_CALL_REVIEW_LOOKBACK_DAYS }).toString(),
		endExclusive: statutoryReviewWindow(today).endExclusive,
	};
}

/**
 * The organization's on-call findings in the review list's days (`reviewWindow`), with their
 * acknowledgement states: informational under-band weeks still running are left out, the notice of
 * terms with no on-call frame recorded is kept.
 */
export async function judgeOnCallReviewFindings(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly today: PlainDate;
		readonly now: Instant;
	},
): Promise<OnCallFinding[]> {
	const preferences = await loadOrganizationStatutoryPreferences(db, input.organizationId);
	return attachAcknowledgementStates(
		db,
		input.organizationId,
		(
			await evaluateOnCallFindings(db, {
				organizationId: input.organizationId,
				timezone: input.timezone,
				window: reviewWindow(input.today),
				preferences,
				now: input.now,
			})
		).filter(
			(finding) => finding.severity !== "info" || finding.kind === "on_call_frame_unrecorded",
		),
	);
}

/** The status card's days: the last and next four weeks, as the card says. */
function statusWindow(now: Instant, timezone: string) {
	const today = plainDateAt(now, timezone);
	return {
		start: today.subtract({ days: ON_CALL_STATUS_LOOKBACK_DAYS }).toString(),
		endExclusive: today.add({ days: ON_CALL_STATUS_LOOKAHEAD_DAYS + 1 }).toString(),
	};
}

/**
 * The on-call review list's findings as Reviews & Conflicts shows them, by finding id; none for a
 * finding whose shift or terms no longer exist.
 */
export async function presentOnCallReviewFindings(
	db: Reader,
	input: { readonly organizationId: string; readonly timezone: string },
	findings: readonly StatutoryFinding[],
): Promise<ReadonlyMap<string, OnCallReviewDetail>> {
	const [terms, calls] = await Promise.all([
		termsPeriodsBySubject(db, input.organizationId, findings),
		callsBySubject(
			db,
			input,
			findings.filter((finding) => isOnCallAgreementFindingKind(finding.kind)),
		),
	]);
	const details = new Map<string, OnCallReviewDetail>();
	for (const finding of findings) {
		const { id, kind, subjectKey } = finding;
		const { tier, used, limit } = finding.summary;
		const shiftId = shiftIdOfSubject(subjectKey);
		const agreement =
			isOnCallAgreementFindingKind(kind) && shiftId
				? { findingKind: kind, target: { shiftId } }
				: null;
		const call = agreement ? (calls.get(subjectKey) ?? null) : null;
		const termsPeriod = terms.get(subjectKey) ?? null;
		// The shift or the terms are gone since they were judged: nothing to show or agree to.
		if ((agreement && !call) || (termsIdOfSubject(subjectKey) && !termsPeriod)) continue;
		details.set(id, {
			type: "on_call_finding",
			agreement,
			figures: { tier, used, limit },
			terms: termsPeriod,
			call,
			documentedReason: documentedReasonOf(finding),
		});
	}
	return details;
}

export interface OnCallEmployeeStatus {
	readonly audience: StatutoryAudience;
	/** Today's on-call terms, or null when the employee is not on call today. */
	readonly terms: OnCallTermsView | null;
	/** Whether the employee has confirmed on-call terms at all (past, present or future). */
	readonly hasOnCallTerms: boolean;
	readonly findings: readonly OnCallFindingView[];
	readonly referenceEvents: readonly OnCallReferenceEvent[];
	readonly method: OnCallReferenceMethod;
	/** The organization timezone the frame's wall-clock times are in. */
	readonly timezone: string;
}

/** The employee's on-call findings in the status window, with their acknowledgement states. */
async function loadOnCallStatusFindings(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly timezone: string;
		readonly now: Instant;
		readonly audience: StatutoryAudience;
		readonly selfView: boolean;
	},
) {
	const preferences = await loadOrganizationStatutoryPreferences(db, input.organizationId);
	return attachAcknowledgementStates(
		db,
		input.organizationId,
		await evaluateOnCallFindings(db, {
			organizationId: input.organizationId,
			timezone: input.timezone,
			window: statusWindow(input.now, input.timezone),
			employeeIds: [input.employeeId],
			publishedShiftsOnly: input.selfView && input.audience === "restricted",
			preferences,
			now: input.now,
		}),
	);
}

/**
 * One employee's on-call status for Employee Detail, the employee's own profile and Absences.
 * The caller authorizes (org admin, a manager whose scope reaches the employee, or the employee).
 * The employee's own view (unless they are an org admin) judges published shifts only: employees
 * never see draft shifts, so a draft call must not show up as a finding or as band minutes.
 */
export async function loadOnCallEmployeeStatus(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly timezone: string;
		readonly now: Instant;
		readonly audience: StatutoryAudience;
		/** Whether the viewer is the employee themself. */
		readonly selfView: boolean;
		readonly method: OnCallReferenceMethod;
	},
): Promise<OnCallEmployeeStatus> {
	await loadEmployeeInOrganization(db, input);
	const [anyTerms] = await db
		.select({ id: employeeEmploymentHistory.id })
		.from(employeeEmploymentHistory)
		.where(
			and(
				eq(employeeEmploymentHistory.organizationId, input.organizationId),
				eq(employeeEmploymentHistory.employeeId, input.employeeId),
				eq(employeeEmploymentHistory.scheduleSource, "on_call"),
				eq(employeeEmploymentHistory.reviewState, "confirmed"),
			),
		)
		.orderBy(asc(employeeEmploymentHistory.validFromDate))
		.limit(1);
	const empty: OnCallEmployeeStatus = {
		audience: input.audience,
		terms: null,
		hasOnCallTerms: false,
		findings: [],
		referenceEvents: [],
		method: input.method,
		timezone: input.timezone,
	};
	if (!anyTerms) return empty;

	const today = plainDateAt(input.now, input.timezone);
	// Independent reads on a pool-backed client: today's terms, the findings and the events.
	const [contract, findings, referenceEvents] = await Promise.all([
		resolveEffectiveContractOnDay(db, {
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			date: today,
			timezoneOverride: input.timezone,
		}),
		loadOnCallStatusFindings(db, input),
		listOnCallReferenceEvents(db, {
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			from: today.subtract({ days: ON_CALL_EVENT_LOOKBACK_DAYS }).toString(),
			untilExclusive: today.add({ days: 1 }).toString(),
			method: input.method,
		}),
	]);
	// Terms that outlive the employment are no on-call status: as the monitor, require employment.
	const terms =
		contract?.isEmployedOnDay && contract.onCallTerms
			? {
					hoursKind: contract.onCallTerms.hoursKind,
					weeklyMinutes: contract.onCallTerms.weeklyMinutes,
					dailyMinutes: contract.onCallTerms.dailyMinutes,
					frame: contract.onCallTerms.frame,
				}
			: null;
	return {
		audience: input.audience,
		terms,
		hasOnCallTerms: true,
		findings: redactStatutoryFindings(findings, input.audience),
		referenceEvents,
		method: input.method,
		timezone: input.timezone,
	};
}

export interface OnCallPayrollReferenceRow extends OnCallReferenceEvent {
	readonly employeeId: string;
	readonly employeeName: string;
}

export type OnCallPayrollRefusal = "on_call_payroll_range_too_long";

/**
 * Sick-leave starts and public holidays of every on-call employee in a payroll period, each with
 * its reference hours, for Payroll Export / comparison preparation. Reads only: settled days and
 * closed months are never touched. Only employees with on-call terms overlapping the period (or
 * the sick leave running into it) are read, in one batch; ranges longer than
 * {@link ON_CALL_PAYROLL_MAX_MONTHS} months are refused.
 */
export async function listOnCallPayrollReferenceRows(
	db: Reader,
	input: {
		readonly organizationId: string;
		/** Inclusive payroll period, `YYYY-MM-DD`. */
		readonly startDate: string;
		readonly endDate: string;
		readonly method: OnCallReferenceMethod;
		/** The reader's payroll scope; null or left out: every employee of the organization. */
		readonly employeeIds?: readonly string[] | null;
	},
): Promise<OnCallPayrollReferenceRow[]> {
	const start = parsePlainDate(input.startDate);
	const end = parsePlainDate(input.endDate);
	if (onCallPayrollRangeTooLong(input.startDate, input.endDate)) {
		throw new ValidationError({
			message: `List on-call reference hours for at most ${ON_CALL_PAYROLL_MAX_MONTHS} months at a time`,
			field: "endDate",
			refusal: "on_call_payroll_range_too_long" satisfies OnCallPayrollRefusal,
		});
	}
	if (comparePlainDates(end, start) < 0) return [];
	if (input.employeeIds?.length === 0) return [];
	const until = end.add({ days: 1 }).toString();

	// Confirmed on-call terms starting before the period ends. Their end is checked below, against
	// each employee's own first event, so only these employees' sick leave is walked back.
	const terms = await db
		.select({
			employeeId: employeeEmploymentHistory.employeeId,
			validUntilDate: employeeEmploymentHistory.validUntilDate,
		})
		.from(employeeEmploymentHistory)
		.where(
			and(
				eq(employeeEmploymentHistory.organizationId, input.organizationId),
				eq(employeeEmploymentHistory.scheduleSource, "on_call"),
				eq(employeeEmploymentHistory.reviewState, "confirmed"),
				lt(employeeEmploymentHistory.validFromDate, until),
				input.employeeIds
					? inArray(employeeEmploymentHistory.employeeId, [...input.employeeIds])
					: undefined,
			),
		);
	if (terms.length === 0) return [];
	// An illness running into the period is dated from its own (first leave's) start: terms must
	// cover that day.
	const firstEventOf = await earliestSickStarts(db, {
		organizationId: input.organizationId,
		employeeIds: [...new Set(terms.map((row) => row.employeeId))],
		from: input.startDate,
		// Leave starting on the first day may continue an illness from before the period.
		untilExclusive: start.add({ days: 1 }).toString(),
	});
	const employeeIds = [
		...new Set(
			terms
				.filter((row) => {
					const from = firstEventOf.get(row.employeeId) ?? input.startDate;
					return row.validUntilDate === null || row.validUntilDate > from;
				})
				.map((row) => row.employeeId),
		),
	].toSorted();
	if (employeeIds.length === 0) return [];

	const [names, events] = await Promise.all([
		employeeDisplayNames(db, input.organizationId, employeeIds),
		listOnCallReferenceEventsBatch(db, {
			organizationId: input.organizationId,
			employeeIds,
			from: input.startDate,
			untilExclusive: until,
			method: input.method,
		}),
	]);
	return [...events]
		.flatMap(([employeeId, list]) =>
			list.map((event) => ({
				...event,
				employeeId,
				employeeName: names.get(employeeId) || employeeId,
			})),
		)
		.toSorted(
			(a, b) =>
				a.eventDate.localeCompare(b.eventDate) || a.employeeName.localeCompare(b.employeeName),
		);
}
