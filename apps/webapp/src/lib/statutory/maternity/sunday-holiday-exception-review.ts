/**
 * Sunday and public-holiday exceptions for org admins (#2120, spec #2058), in the Maternity protection
 * review domain: the findings on work on Sundays and public holidays, and the acknowledgement that
 * documents the conditions of § 6 Abs. 1 MuSchG for one. As for every statutory acknowledgement the
 * admin acknowledges what they were shown: the finding is evaluated again and refused when its
 * fingerprint changed, or while its week has no substitute day, as nothing would then be covered.
 *
 * Z8 keeps that the conditions were confirmed and which ground of § 10 ArbZG applies: no reason,
 * document or note, as none of them may hold a health fact. Documenting one goes through the
 * documenting command with the maternity write policy (`maternity-write-policy.ts`): judged and
 * recorded under the lock, and audited with the opaque acknowledgement id only.
 */
import { dateFromInstant, type Instant, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import {
	listStatutoryAcknowledgements,
	type StatutoryAcknowledgementRecord,
} from "../acknowledgements";
import { defineDocumentation } from "../documenting/define-documentation";
import { refuseDocumentation, type StatutoryDocumentationRefusal } from "../documenting/refusals";
import { employeeDisplayNames } from "../employee-display-names";
import type { StatutoryFinding } from "../finding";
import type { StatutoryReviewProjection } from "../review-projection";
import { statutoryReviewWindow } from "../review-window";
import {
	CONDITIONS_CONFIRMED,
	checkExceptionDay,
	currentRosterIds,
	evaluateMaternityFindings,
	exceptionActorNames,
	type MaternityExceptionTarget,
	rejudgeExceptionFinding,
} from "./exception-review";
import { maternityWritePolicy } from "./maternity-write-policy";
import { forbiddenWorkOf } from "./work-spans";
import { type ArbzgSundayGround, isArbzgSundayGround } from "./protection-record-kinds";
import {
	isSundayHolidayExceptionFinding,
	loadSundayHolidayAcknowledgements,
	MATERNITY_SUNDAY_HOLIDAY_EXCEPTION,
} from "./sunday-holiday-exception";
import { shiftToAcknowledge } from "./sunday-holiday-work";
import { withoutBoundValues } from "./value-free-failure";

type Reader = Pick<DatabaseClient, "select" | "query">;

export type MaternitySundayHolidayExceptionRefusal =
	| Extract<
			StatutoryDocumentationRefusal,
			"statutory_finding_not_found" | "statutory_finding_changed"
	  >
	/** One of the conditions of § 6 Abs. 1 is not confirmed, or the ground is none of § 10 ArbZG. */
	| "maternity_sunday_holiday_conditions"
	/** The week of the work has no work-free substitute day. */
	| "maternity_sunday_holiday_substitute_day";

/** What the admin confirms (§ 6 Abs. 1 Satz 2 MuSchG). */
export interface SundayHolidayExceptionConditions {
	/** She expressly declared her willingness. */
	readonly willingness: boolean;
	/** The risk assessment rules out that she is unacceptably endangered by working alone. */
	readonly loneWorkRiskRuledOut: boolean;
	/** The exception of § 10 ArbZG that allows the work. */
	readonly arbzgGround: ArbzgSundayGround;
}

/** The ground an acknowledgement names. */
function arbzgGroundOf(
	record: Pick<StatutoryAcknowledgementRecord, "metadata">,
): ArbzgSundayGround | null {
	const { arbzgGround } = record.metadata;
	return isArbzgSundayGround(arbzgGround) ? arbzgGround : null;
}

export interface SundayHolidayExceptionAcknowledgementView {
	readonly id: string;
	readonly acknowledgedAt: Date;
	readonly acknowledgedByName: string;
	readonly arbzgGround: ArbzgSundayGround | null;
	readonly covers: boolean;
}

/** A Sunday or holiday finding for org admins: open, or covered when listed with `includeAcknowledged`. */
export interface SundayHolidayExceptionItem {
	readonly findingId: string;
	readonly employeeId: string;
	readonly employeeName: string;
	readonly subjectKey: string;
	readonly periodStart: string;
	readonly minutes: number;
	/** When the restricted work lies, in the organization's zone. */
	readonly from: Date;
	readonly until: Date;
	readonly legalReference: string;
	readonly acknowledgementStatus: "none" | "current" | "stale";
	/** Its week has no work-free substitute day: nothing covers it until there is one. */
	readonly withoutSubstituteDay: boolean;
	/** What the admin acknowledges; passed back as the expected precondition. */
	readonly inputFingerprint: string;
	/** Newest first. */
	readonly acknowledgements: readonly SundayHolidayExceptionAcknowledgementView[];
}

export interface SundayHolidayExceptionList {
	readonly timezone: string;
	readonly items: readonly SundayHolidayExceptionItem[];
}

const evaluateSundayHolidayFindings = async (
	db: Reader,
	input: Parameters<typeof evaluateMaternityFindings>[1],
) => (await evaluateMaternityFindings(db, input)).filter(isSundayHolidayExceptionFinding);

/** The organization's Sunday and holiday findings in the review horizon, oldest day first. */
export async function listSundayHolidayExceptions(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly now: Instant;
		readonly includeAcknowledged?: boolean;
	},
): Promise<SundayHolidayExceptionList> {
	return withoutBoundValues("listSundayHolidayExceptions", async () => {
		const { organizationId, now } = input;
		const timezone = await loadOrganizationTimezone(db, organizationId);
		const findings = await evaluateSundayHolidayFindings(db, {
			organizationId,
			timezone,
			now,
			employeeIds: await currentRosterIds(db, organizationId, now),
			window: statutoryReviewWindow(plainDateAt(now, timezone)),
		});
		const employeeIds = [...new Set(findings.map((finding) => finding.employeeId))];
		const records = await loadSundayHolidayAcknowledgements(db, { organizationId, employeeIds });
		const names = await employeeDisplayNames(db, organizationId, employeeIds);
		const actorName = await exceptionActorNames(
			db,
			records.map((record) => record.acknowledgedBy),
		);
		const items = findings.flatMap((finding): SundayHolidayExceptionItem[] => {
			const status = finding.acknowledgement?.status ?? "none";
			if (status === "current" && !input.includeAcknowledged) return [];
			const documenting = new Set(finding.acknowledgement?.recordIds);
			const work = forbiddenWorkOf(finding);
			return [
				{
					findingId: finding.id,
					employeeId: finding.employeeId,
					employeeName: names.get(finding.employeeId) || finding.employeeId,
					subjectKey: finding.subjectKey,
					periodStart: finding.periodStart,
					minutes: finding.coveredMinutes ?? 0,
					from: dateFromInstant(work.start),
					until: dateFromInstant(work.end),
					legalReference: finding.legalReference,
					acknowledgementStatus: status,
					withoutSubstituteDay: finding.exceptionUnavailable ?? false,
					inputFingerprint: finding.inputFingerprint,
					acknowledgements: records
						.filter(
							(record) =>
								record.employeeId === finding.employeeId &&
								(record.subjectKey === finding.subjectKey || documenting.has(record.id)),
						)
						.map((record) => ({
							id: record.id,
							acknowledgedAt: record.acknowledgedAt,
							acknowledgedByName: actorName(record.acknowledgedBy),
							arbzgGround: arbzgGroundOf(record),
							covers: status === "current" && documenting.has(record.id),
						})),
				},
			];
		});
		items.sort(
			(left, right) =>
				left.periodStart.localeCompare(right.periodStart) ||
				left.employeeName.localeCompare(right.employeeName) ||
				left.findingId.localeCompare(right.findingId),
		);
		return { timezone, items };
	});
}

/** Judges one Sunday or holiday finding again, on its day. */
export const sundayHolidayExceptionReviewProjection: StatutoryReviewProjection<
	MaternityExceptionTarget,
	{ readonly finding: StatutoryFinding }
> = {
	reviewDomain: "maternity_protection",
	rejudge: (ctx, target) => rejudgeExceptionFinding(ctx, target, isSundayHolidayExceptionFinding),
	// Nothing would be covered while the week has no substitute day; told only for the work shown.
	acknowledgeable: ({ finding }) =>
		finding.exceptionUnavailable
			? {
					status: "not_acknowledgeable",
					refusal: "maternity_sunday_holiday_substitute_day",
					message: "The week of the work has no work-free substitute day",
					appliesOnWrite: "after_fingerprint",
				}
			: { status: "acknowledgeable" },
};

/**
 * Documents the Sunday and holiday exception for one finding as an org admin (`documenting/`),
 * with the confirmed conditions and the ground, never free text.
 */
export const acknowledgeSundayHolidayException = defineDocumentation({
	acknowledgementKind: MATERNITY_SUNDAY_HOLIDAY_EXCEPTION,
	projection: sundayHolidayExceptionReviewProjection,
	write: maternityWritePolicy<MaternityExceptionTarget>("acknowledgeSundayHolidayException"),
	checkRequest(target: MaternityExceptionTarget, conditions: SundayHolidayExceptionConditions) {
		if (
			!conditions.willingness ||
			!conditions.loneWorkRiskRuledOut ||
			!isArbzgSundayGround(conditions.arbzgGround)
		) {
			throw refuseDocumentation(
				"maternity_sunday_holiday_conditions" satisfies MaternitySundayHolidayExceptionRefusal,
				"Every condition of the exception must be confirmed, with a ground of § 10 ArbZG",
			);
		}
		checkExceptionDay(target);
	},
	prepare(ctx, { finding }, { arbzgGround }: SundayHolidayExceptionConditions) {
		const shift = shiftToAcknowledge(finding);
		return {
			reason: CONDITIONS_CONFIRMED,
			metadata: {
				willingness: true,
				loneWorkRiskRuledOut: true,
				arbzgGround,
				workDay: finding.periodStart,
				...(shift ? { shift } : {}),
			},
			// Another ground is another acknowledgement.
			revision: arbzgGround,
			acknowledgedAt: dateFromInstant(ctx.now),
		};
	},
});

/** An acknowledgement as the personal data export shows it. */
export interface SundayHolidayExceptionForExport {
	readonly workDay: string | null;
	readonly willingness: boolean;
	readonly loneWorkRiskRuledOut: boolean;
	readonly arbzgGround: ArbzgSundayGround | null;
	readonly acknowledgedAt: Date;
	readonly acknowledgedBy: string;
}

/** All of the employee's Sunday and holiday exceptions, oldest first. Not a viewer's read. */
export async function readSundayHolidayExceptionsForExport(
	db: Pick<DatabaseClient, "select">,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<SundayHolidayExceptionForExport[]> {
	return withoutBoundValues("readSundayHolidayExceptionsForExport", async () => {
		const records = await listStatutoryAcknowledgements(db, {
			...scope,
			kind: MATERNITY_SUNDAY_HOLIDAY_EXCEPTION,
		});
		return records.toReversed().map((record) => ({
			workDay: typeof record.metadata.workDay === "string" ? record.metadata.workDay : null,
			willingness: record.metadata.willingness === true,
			loneWorkRiskRuledOut: record.metadata.loneWorkRiskRuledOut === true,
			arbzgGround: arbzgGroundOf(record),
			acknowledgedAt: record.acknowledgedAt,
			acknowledgedBy: record.acknowledgedBy,
		}));
	});
}
