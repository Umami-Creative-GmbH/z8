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
import { dateFromInstant } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	listStatutoryAcknowledgements,
	type StatutoryAcknowledgementRecord,
} from "../acknowledgements";
import { defineDocumentation } from "../documenting/define-documentation";
import { type DocumentationRefusalCode, refuseDocumentation } from "../documenting/refusals";
import type { StatutoryFinding } from "../finding";
import type { StatutoryReviewProjection, StatutoryReviewReadContext } from "../review-projection";
import {
	CONDITIONS_CONFIRMED,
	checkExceptionDay,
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

export type MaternitySundayHolidayExceptionRefusal = Extract<
	DocumentationRefusalCode,
	| "statutory_finding_not_found"
	| "statutory_finding_changed"
	| "maternity_sunday_holiday_conditions"
	| "maternity_sunday_holiday_substitute_day"
>;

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

/** What Reviews & Conflicts shows of a Sunday or holiday finding. Org admins only. */
export interface SundayHolidayExceptionDetail {
	readonly type: "maternity_sunday_holiday_exception";
	readonly minutes: number;
	/** When the restricted work lies, and the organization's zone it is judged and shown in. */
	readonly from: Date;
	readonly until: Date;
	readonly timezone: string;
	/** Its week has no work-free substitute day: nothing covers it until there is one. */
	readonly withoutSubstituteDay: boolean;
	/** Newest first. */
	readonly acknowledgements: readonly SundayHolidayExceptionAcknowledgementView[];
}

/** The detail of each of `findings`, with what was acknowledged for it. */
export async function sundayHolidayExceptionDetails(
	ctx: StatutoryReviewReadContext,
	findings: readonly StatutoryFinding[],
): Promise<(finding: StatutoryFinding) => SundayHolidayExceptionDetail> {
	const timezone = await ctx.timezone();
	const records = await loadSundayHolidayAcknowledgements(ctx.db, {
		organizationId: ctx.organizationId,
		employeeIds: findings.map((finding) => finding.employeeId),
	});
	const actorName = await exceptionActorNames(
		ctx.db,
		records.map((record) => record.acknowledgedBy),
	);
	return (finding) => {
		const documenting = new Set(finding.acknowledgement?.recordIds);
		const work = forbiddenWorkOf(finding);
		return {
			type: "maternity_sunday_holiday_exception",
			minutes: finding.coveredMinutes ?? 0,
			from: dateFromInstant(work.start),
			until: dateFromInstant(work.end),
			timezone,
			withoutSubstituteDay: finding.exceptionUnavailable ?? false,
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
					covers: finding.acknowledgement?.status === "current" && documenting.has(record.id),
				})),
		};
	};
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
			acknowledgedAt: ctx.now,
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
