/**
 * Evening exceptions for org admins (#2119, spec #2058), in the Maternity protection review domain: the
 * findings on work from 20:00 to 22:00, and the acknowledgement that documents the conditions of § 28
 * MuSchG for one. As for every statutory acknowledgement the admin acknowledges what they were shown:
 * the finding is evaluated again and refused when its fingerprint changed.
 *
 * Z8 keeps that the conditions were confirmed and the day the authority received the complete
 * application: no reason, certificate, document or note, as none of them may hold a health fact.
 * Documenting one goes through the documenting command with the maternity write policy
 * (`maternity-write-policy.ts`): judged and recorded under the lock, so neither a publication nor
 * an ending slips in between, and audited with the opaque acknowledgement id only.
 */
import { dateFromInstant, type Instant, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { listStatutoryAcknowledgements } from "../acknowledgements";
import { defineDocumentation } from "../documenting/define-documentation";
import { refuseDocumentation, type StatutoryDocumentationRefusal } from "../documenting/refusals";
import { employeeDisplayNames } from "../employee-display-names";
import type { StatutoryFinding } from "../finding";
import type { StatutoryReviewProjection } from "../review-projection";
import { statutoryReviewWindow } from "../review-window";
import {
	applicationReceivedOnOf,
	eveningExceptionOf,
	isEndedBy,
	isEveningExceptionFinding,
	loadEveningExceptionFacts,
	MATERNITY_EVENING_EXCEPTION,
} from "./evening-exception";
import {
	CONDITIONS_CONFIRMED,
	checkExceptionDay,
	currentRosterIds,
	evaluateMaternityFindings,
	exceptionActorNames,
	isDay,
	type MaternityExceptionTarget,
	rejudgeExceptionFinding,
} from "./exception-review";
import { maternityWritePolicy } from "./maternity-write-policy";
import { forbiddenWorkOf } from "./work-spans";
import { withoutBoundValues } from "./value-free-failure";

type Reader = Pick<DatabaseClient, "select" | "query">;

export type MaternityEveningExceptionRefusal =
	| Extract<
			StatutoryDocumentationRefusal,
			"statutory_finding_not_found" | "statutory_finding_changed"
	  >
	/** One of the conditions of § 28 is not confirmed. */
	| "maternity_evening_conditions"
	/** Not a day, after today, or after the day of the work. */
	| "maternity_evening_application_date"
	/** A refusal or provisional prohibition in force during the work decided on that application. */
	| "maternity_evening_ended";

/** What the admin confirms (§ 28 Abs. 1 MuSchG). */
export interface EveningExceptionConditions {
	/** She expressly declared her willingness. */
	readonly willingness: boolean;
	/** Nothing speaks against it by a medical certificate. */
	readonly medicalClearance: boolean;
	/** The risk assessment rules out that she is unacceptably endangered by working alone. */
	readonly loneWorkRiskRuledOut: boolean;
	/** `YYYY-MM-DD`. */
	readonly applicationReceivedOn: string;
}

export interface EveningExceptionAcknowledgementView {
	readonly id: string;
	readonly acknowledgedAt: Date;
	readonly acknowledgedByName: string;
	readonly applicationReceivedOn: string | null;
	readonly covers: boolean;
}

/** An evening finding for org admins: open, or covered when listed with `includeAcknowledged`. */
export interface EveningExceptionItem {
	readonly findingId: string;
	readonly employeeId: string;
	readonly employeeName: string;
	readonly subjectKey: string;
	readonly periodStart: string;
	readonly minutes: number;
	/** When the evening work lies, in the organization's zone. */
	readonly from: Date;
	readonly until: Date;
	readonly legalReference: string;
	readonly acknowledgementStatus: "none" | "current" | "stale";
	/** An acknowledgement would cover it, but for a refusal or provisional prohibition. */
	readonly ended: boolean;
	/** What the admin acknowledges; passed back as the expected precondition. */
	readonly inputFingerprint: string;
	/** Newest first. */
	readonly acknowledgements: readonly EveningExceptionAcknowledgementView[];
}

export interface EveningExceptionList {
	readonly timezone: string;
	readonly today: string;
	readonly items: readonly EveningExceptionItem[];
}

const evaluateEveningFindings = async (
	db: Reader,
	input: Parameters<typeof evaluateMaternityFindings>[1],
) => (await evaluateMaternityFindings(db, input)).filter(isEveningExceptionFinding);

/** The organization's evening findings in the review horizon, oldest day first. */
export async function listEveningExceptions(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly now: Instant;
		readonly includeAcknowledged?: boolean;
	},
): Promise<EveningExceptionList> {
	return withoutBoundValues("listEveningExceptions", async () => {
		const { organizationId, now } = input;
		const timezone = await loadOrganizationTimezone(db, organizationId);
		const today = plainDateAt(now, timezone);
		const findings = await evaluateEveningFindings(db, {
			organizationId,
			timezone,
			now,
			employeeIds: await currentRosterIds(db, organizationId, now),
			window: statutoryReviewWindow(today),
		});
		const employeeIds = [...new Set(findings.map((finding) => finding.employeeId))];
		const facts = await loadEveningExceptionFacts(db, { organizationId, employeeIds });
		const names = await employeeDisplayNames(db, organizationId, employeeIds);
		const actorName = await exceptionActorNames(
			db,
			[...facts.values()].flatMap((own) =>
				own.acknowledgements.map((record) => record.acknowledgedBy),
			),
		);
		const items = findings.flatMap((finding): EveningExceptionItem[] => {
			const status = finding.acknowledgement?.status ?? "none";
			if (status === "current" && !input.includeAcknowledged) return [];
			const own = facts.get(finding.employeeId);
			const { covering, ended } = eveningExceptionOf(finding, own, timezone);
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
					ended,
					inputFingerprint: finding.inputFingerprint,
					acknowledgements: (own?.acknowledgements ?? [])
						.filter((record) => record.subjectKey === finding.subjectKey)
						.map((record) => ({
							id: record.id,
							acknowledgedAt: record.acknowledgedAt,
							acknowledgedByName: actorName(record.acknowledgedBy),
							applicationReceivedOn: applicationReceivedOnOf(record),
							covers: record.id === covering?.id,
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
		return { timezone, today: today.toString(), items };
	});
}

function refuse(refusal: MaternityEveningExceptionRefusal, message: string): never {
	throw refuseDocumentation(refusal, message);
}

/** Judges one evening finding again, on its day. */
export const eveningExceptionReviewProjection: StatutoryReviewProjection<
	MaternityExceptionTarget,
	{ readonly finding: StatutoryFinding }
> = {
	reviewDomain: "maternity_protection",
	rejudge: (ctx, target) => rejudgeExceptionFinding(ctx, target, isEveningExceptionFinding),
};

/**
 * Documents the evening exception for one finding as an org admin (`documenting/`), with the
 * confirmed conditions and the day the application was received, never free text.
 */
export const acknowledgeEveningException = defineDocumentation({
	acknowledgementKind: MATERNITY_EVENING_EXCEPTION,
	projection: eveningExceptionReviewProjection,
	write: maternityWritePolicy<MaternityExceptionTarget>("acknowledgeEveningException"),
	checkRequest(target: MaternityExceptionTarget, conditions: EveningExceptionConditions) {
		if (
			!conditions.willingness ||
			!conditions.medicalClearance ||
			!conditions.loneWorkRiskRuledOut
		) {
			refuse("maternity_evening_conditions", "Every condition of the exception must be confirmed");
		}
		if (!isDay(conditions.applicationReceivedOn)) {
			refuse("maternity_evening_application_date", "The application date is not a day");
		}
		checkExceptionDay(target);
	},
	async prepare(ctx, { finding }, { applicationReceivedOn }: EveningExceptionConditions) {
		const timezone = await ctx.timezone();
		// The exception starts with the complete application: it documents no work before that day.
		const today = plainDateAt(ctx.now, timezone).toString();
		if (applicationReceivedOn > today || applicationReceivedOn > finding.periodStart) {
			refuse(
				"maternity_evening_application_date",
				"The application must have been received by today and by the day of the work",
			);
		}
		const { employeeId } = ctx.target;
		const facts = (
			await loadEveningExceptionFacts(ctx.db, {
				organizationId: ctx.organizationId,
				employeeIds: [employeeId],
			})
		).get(employeeId);
		const metadata = {
			willingness: true,
			medicalClearance: true,
			loneWorkRiskRuledOut: true,
			applicationReceivedOn,
			workDay: finding.periodStart,
		};
		const acknowledgedAt = dateFromInstant(ctx.now);
		// As coverage is judged: what would cover nothing is refused, and nothing else is.
		const endings = facts?.endings ?? [];
		if (
			endings.some((ending) => isEndedBy(ending, { acknowledgedAt, metadata }, finding, timezone))
		) {
			refuse("maternity_evening_ended", "The authority's decision on this application ends it");
		}
		return {
			reason: CONDITIONS_CONFIRMED,
			metadata,
			// Another application, or one acknowledged after an ending, is another acknowledgement.
			revision: JSON.stringify([applicationReceivedOn, endings.map((ending) => ending.id).sort()]),
			acknowledgedAt,
		};
	},
});

/** An acknowledgement as the personal data export shows it. */
export interface EveningExceptionForExport {
	readonly workDay: string | null;
	readonly willingness: boolean;
	readonly medicalClearance: boolean;
	readonly loneWorkRiskRuledOut: boolean;
	readonly applicationReceivedOn: string | null;
	readonly acknowledgedAt: Date;
	readonly acknowledgedBy: string;
}

/** All of the employee's evening exceptions, oldest first. Not a viewer's read. */
export async function readEveningExceptionsForExport(
	db: Pick<DatabaseClient, "select">,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<EveningExceptionForExport[]> {
	return withoutBoundValues("readEveningExceptionsForExport", async () => {
		const records = await listStatutoryAcknowledgements(db, {
			...scope,
			kind: MATERNITY_EVENING_EXCEPTION,
		});
		return records.toReversed().map((record) => ({
			workDay: typeof record.metadata.workDay === "string" ? record.metadata.workDay : null,
			willingness: record.metadata.willingness === true,
			medicalClearance: record.metadata.medicalClearance === true,
			loneWorkRiskRuledOut: record.metadata.loneWorkRiskRuledOut === true,
			applicationReceivedOn: applicationReceivedOnOf(record),
			acknowledgedAt: record.acknowledgedAt,
			acknowledgedBy: record.acknowledgedBy,
		}));
	});
}
