/**
 * The review-inbox projection of the ArbZG § 11 Sunday and holiday rest monitor (#2123): recorded
 * work and published shifts of the organization's current roster, drafts never counted, so a
 * Sunday worked without any shift is caught too. A future day is covered by a roster up to the
 * organization's last published shift ("roster published through"); later days are unknown.
 * Through 31 March it also judges the previous calendar year, whose annual finding is final then;
 * replacement rest days are judged over the horizon alone: each is its own finding, dated by its
 * worked day, and drops out of the inbox a week after its window closed, like any other day.
 * Org admins only: the items carry full findings with their input fingerprints.
 */
import { employee } from "@/db/schema";
import { type Instant, type PlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import { onCurrentRoster } from "@/lib/employee-lifecycle/current-roster";
import { employeeDisplayNames } from "../employee-display-names";
import type { StatutoryEvidenceDates, StatutoryQuantity } from "../finding";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import type { StatutoryReviewProjection } from "../review-projection";
import { statutoryReviewWindow } from "../review-window";
import type { LocalDays } from "./days";
import { loadRosterPublishedThrough, type SundayRestReader } from "./facts";
import {
	evaluateJudgedSundayRestFindings,
	type JudgedSundayRestFinding,
	judgeSundayRestFindings,
	type SundayRestEvaluationRequest,
	type SundayRestFinding,
	sundayRestArrangementsOf,
	sundayRestReplacementRestDaysOf,
} from "./monitor";
import type { ReplacementRestDay } from "./replacement-rest-day";

export interface SundayRestReviewItem {
	readonly employeeId: string;
	readonly employeeName: string;
	readonly finding: SundayRestFinding;
}

/** The last month (March) in which the previous calendar year's annual finding is still judged. */
const ANNUAL_REVIEW_GRACE_LAST_MONTH = 3;

/**
 * The days the review projection judges: the inbox's horizon, and through 31 March also the
 * previous calendar year, so its final annual finding stays listed and can be documented.
 */
function sundayRestReviewWindow(today: PlainDate): LocalDays {
	const window = statutoryReviewWindow(today);
	if (today.month > ANNUAL_REVIEW_GRACE_LAST_MONTH) return window;
	return { ...window, start: today.with({ year: today.year - 1, month: 1, day: 1 }).toString() };
}

interface SundayRestReviewInput {
	readonly organizationId: string;
	readonly timezone: string;
	readonly now: Instant;
	/** Today in `timezone`, when the caller knows it (the review inbox); else from `now`. */
	readonly today?: PlainDate;
	/** The current roster when null or left out. */
	readonly employeeIds?: readonly string[] | null;
}

/** The review projection's findings, without acknowledgement states, with what a review documents. */
export async function judgeSundayRestReviewFindings(
	db: SundayRestReader,
	input: SundayRestReviewInput,
): Promise<JudgedSundayRestFinding[]> {
	const request = await sundayRestReviewRequest(db, input);
	return request ? judgeSundayRestFindings(db, request) : [];
}

/** The review list's findings with their acknowledgement states and what a review documents. */
export async function judgeSundayRestReviewList(
	db: SundayRestReader,
	input: SundayRestReviewInput,
): Promise<JudgedSundayRestFinding[]> {
	const request = await sundayRestReviewRequest(db, input);
	return request ? evaluateJudgedSundayRestFindings(db, request) : [];
}

/** One Sunday rest finding, as the admin was shown it. */
export interface SundayRestReviewTarget {
	readonly employeeId: string;
	readonly findingKind: string;
	readonly subjectKey: string;
}

/**
 * Judges one employee's Sunday rest findings again as the review list does (the horizon, the
 * published roster, through 31 March the previous year) and picks the one named; null when there
 * is nothing to review.
 */
export const sundayRestReviewProjection: StatutoryReviewProjection<
	SundayRestReviewTarget,
	JudgedSundayRestFinding
> = {
	reviewDomain: "sunday_holiday_rest",
	async rejudge(ctx, target) {
		const judged = await judgeSundayRestReviewFindings(ctx.db, {
			organizationId: ctx.organizationId,
			timezone: await ctx.timezone(),
			now: ctx.now,
			employeeIds: [target.employeeId],
		});
		return (
			judged.find(
				({ finding }) =>
					finding.kind === target.findingKind && finding.subjectKey === target.subjectKey,
			) ?? null
		);
	},
};

async function sundayRestReviewRequest(
	db: SundayRestReader,
	input: SundayRestReviewInput,
): Promise<SundayRestEvaluationRequest | null> {
	const employeeIds =
		input.employeeIds ??
		(
			await db
				.select({ id: employee.id })
				.from(employee)
				.where(onCurrentRoster(input.organizationId, employee, input.now))
		).map((row) => row.id);
	if (employeeIds.length === 0) return null;
	const today = input.today ?? plainDateAt(input.now, input.timezone);
	const publishedThrough = await loadRosterPublishedThrough(db, input);
	const coveredEnd =
		publishedThrough && publishedThrough.until(today).sign <= 0
			? publishedThrough.add({ days: 1 })
			: today;
	return {
		organizationId: input.organizationId,
		timezone: input.timezone,
		window: sundayRestReviewWindow(today),
		replacementWindow: statutoryReviewWindow(today),
		employeeIds,
		shiftStatuses: ["published"],
		coveredFuture: { start: today.toString(), endExclusive: coveredEnd.toString() },
		preferences: await loadOrganizationStatutoryPreferences(db, input.organizationId),
		now: input.now,
	};
}

/**
 * Open (and documented) Sunday rest findings for Settings → Contracts → Reviews & Conflicts, with
 * their acknowledgement state, ordered by period and name.
 */
export async function listSundayRestReviewItems(
	db: SundayRestReader,
	input: SundayRestReviewInput,
): Promise<SundayRestReviewItem[]> {
	const findings = (await judgeSundayRestReviewList(db, input)).map(({ finding }) => finding);
	const names = await employeeDisplayNames(db, input.organizationId, [
		...new Set(findings.map((finding) => finding.employeeId)),
	]);
	return findings
		.map((finding) => ({
			employeeId: finding.employeeId,
			employeeName: names.get(finding.employeeId) || finding.employeeId,
			finding,
		}))
		.toSorted(
			(a, b) =>
				a.finding.periodStart.localeCompare(b.finding.periodStart) ||
				a.employeeName.localeCompare(b.employeeName) ||
				a.finding.id.localeCompare(b.finding.id),
		);
}

/** One Sunday rest finding as Reviews & Conflicts shows it to org admins: days and dates only. */
export interface SundayRestReview {
	readonly findingId: string;
	readonly employeeId: string;
	readonly employeeName: string;
	readonly kind: SundayRestFinding["kind"];
	readonly subjectKey: string;
	readonly severity: SundayRestFinding["severity"];
	readonly legalReference: string;
	readonly workedSundays: number;
	readonly workableSundays: number;
	readonly requiredFreeSundays: number | null;
	readonly provisional: boolean;
	readonly evidence: StatutoryEvidenceDates | null;
	/** A missing replacement day (#2124): the days `[start, endExclusive)` that could replace it. */
	readonly window: LocalDays | null;
	/** Missing rest beside a replacement day (#2126): the rest needed, in minutes; else null. */
	readonly requiredRestMinutes: number | null;
	/** The free days that could replace the worked day, with the rest beside them (#2126). */
	readonly replacementDays: readonly ReplacementRestDay[];
	/** References of the § 12 collective arrangements it rests on (#2125). */
	readonly arrangements: readonly string[];
	readonly acknowledgementStatus: "none" | "current" | "stale";
	readonly inputFingerprint: string;
}

function factNumber(finding: SundayRestFinding, name: string): number | null {
	const value = finding.adminDetail?.facts?.[name];
	return typeof value === "number" ? value : null;
}

function quantity(
	of: StatutoryQuantity | undefined,
	unit: StatutoryQuantity["unit"],
): number | null {
	return of?.unit === unit ? of.value : null;
}

function replacementWindowOf(finding: SundayRestFinding): SundayRestReview["window"] {
	const start = finding.adminDetail?.facts?.windowStart;
	const endExclusive = finding.adminDetail?.facts?.windowEndExclusive;
	return typeof start === "string" && typeof endExclusive === "string"
		? { start, endExclusive }
		: null;
}

/** The org-admin review list of Settings → Contracts → Reviews & Conflicts. */
export async function listSundayRestReviews(
	db: SundayRestReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly now: Instant;
		/** Also list findings a current acknowledgement documents. */
		readonly includeAcknowledged?: boolean;
	},
): Promise<SundayRestReview[]> {
	const items = await listSundayRestReviewItems(db, input);
	return items
		.filter(
			(item) => input.includeAcknowledged || item.finding.acknowledgement?.status !== "current",
		)
		.map(({ employeeName, finding }) => ({
			findingId: finding.id,
			employeeId: finding.employeeId,
			employeeName,
			kind: finding.kind,
			subjectKey: finding.subjectKey,
			severity: finding.severity,
			legalReference: finding.legalReference,
			workedSundays: quantity(finding.summary.used, "days") ?? 0,
			workableSundays: quantity(finding.summary.limit, "days") ?? 0,
			requiredFreeSundays: factNumber(finding, "requiredFreeSundays"),
			provisional: finding.provisional ?? false,
			evidence: finding.evidence ?? null,
			window: replacementWindowOf(finding),
			requiredRestMinutes: quantity(finding.summary.limit, "minutes"),
			replacementDays: sundayRestReplacementRestDaysOf(finding),
			arrangements: sundayRestArrangementsOf(finding),
			acknowledgementStatus: finding.acknowledgement?.status ?? "none",
			inputFingerprint: finding.inputFingerprint,
		}));
}
