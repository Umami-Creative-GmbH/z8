/**
 * Evening exceptions for org admins (#2119, spec #2058), in the Maternity protection review domain: the
 * findings on work from 20:00 to 22:00, and the acknowledgement that documents the conditions of § 28
 * MuSchG for one. As for every statutory acknowledgement the admin acknowledges what they were shown:
 * the finding is evaluated again and refused when its fingerprint changed.
 *
 * Z8 keeps that the conditions were confirmed and the day the authority received the complete
 * application: no reason, certificate, document or note, as none of them may hold a health fact.
 * The write goes through `record-write.ts`: judged and recorded under the lock, so neither a
 * publication nor an ending slips in between, and audited with the opaque acknowledgement id only.
 */
import { inArray } from "drizzle-orm";
import { user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { buildAuthUserDisplayName } from "@/lib/auth/derived-user-name";
import {
	dateFromInstant,
	type Instant,
	instantFromDate,
	parsePlainDate,
	plainDateAt,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { onCurrentRoster } from "@/lib/employee-lifecycle/current-roster";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import {
	listStatutoryAcknowledgements,
	recordStatutoryAcknowledgement,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { employeeDisplayNames } from "../employee-display-names";
import { loadEmployeeInOrganization } from "../employee-scope";
import type { StatutoryFinding } from "../finding";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import { statutoryReviewWindow } from "../review-window";
import {
	applicationReceivedOnOf,
	eveningExceptionOf,
	isEndedBy,
	isEveningExceptionFinding,
	loadEveningExceptionFacts,
	MATERNITY_EVENING_EXCEPTION,
} from "./evening-exception";
import { maternityScheduleContributor } from "./maternity-contributor";
import { forbiddenWorkOf } from "./night-work";
import { auditEntry, inRecordWriteTransaction } from "./record-write";
import { withoutBoundValues } from "./value-free-failure";

type Reader = Pick<DatabaseClient, "select" | "query">;

export type MaternityEveningExceptionRefusal =
	| "statutory_finding_not_found"
	| "statutory_finding_changed"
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

/** What is stored as the acknowledgement's reason: never free text. */
const CONDITIONS_CONFIRMED = "conditions_confirmed";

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

async function evaluateEveningFindings(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly now: Instant;
		readonly employeeIds: readonly string[];
		readonly window: { readonly start: string; readonly endExclusive: string };
	},
): Promise<StatutoryFinding[]> {
	const findings = await maternityScheduleContributor.evaluate({
		...input,
		db,
		proposedShifts: [],
		replacesShiftId: null,
		preferences: await loadOrganizationStatutoryPreferences(db, input.organizationId),
	});
	return findings.filter(isEveningExceptionFinding);
}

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
		const roster = await db
			.select({ id: employee.id })
			.from(employee)
			.where(onCurrentRoster(organizationId, employee, now));
		const findings = await evaluateEveningFindings(db, {
			organizationId,
			timezone,
			now,
			employeeIds: roster.map((row) => row.id),
			window: statutoryReviewWindow(today),
		});
		const employeeIds = [...new Set(findings.map((finding) => finding.employeeId))];
		const facts = await loadEveningExceptionFacts(db, { organizationId, employeeIds });
		const names = await employeeDisplayNames(db, organizationId, employeeIds);
		const actorName = await userNames(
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

async function userNames(db: Reader, userIds: readonly string[]) {
	const rows =
		userIds.length === 0
			? []
			: await db
					.select({
						id: user.id,
						firstName: user.firstName,
						lastName: user.lastName,
						name: user.name,
						email: user.email,
					})
					.from(user)
					.where(inArray(user.id, [...new Set(userIds)].sort()));
	const names = new Map(rows.map((row) => [row.id, buildAuthUserDisplayName(row)]));
	return (id: string) => names.get(id) || id;
}

function refuse(refusal: MaternityEveningExceptionRefusal, message: string): never {
	throw new ValidationError({ message, refusal });
}

function isDay(value: string): boolean {
	try {
		parsePlainDate(value);
		return true;
	} catch {
		return false;
	}
}

/** Acknowledges the evening exception for one finding as an org admin. */
export async function acknowledgeEveningException(
	db: Pick<DatabaseClient, "transaction">,
	input: EveningExceptionConditions & {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly actorUserId: string;
		readonly subjectKey: string;
		readonly periodStart: string;
		readonly expectedFingerprint: string;
	},
): Promise<{ id: string }> {
	const { organizationId, employeeId, actorUserId, applicationReceivedOn } = input;
	if (!input.willingness || !input.medicalClearance || !input.loneWorkRiskRuledOut) {
		refuse("maternity_evening_conditions", "Every condition of the exception must be confirmed");
	}
	if (!isDay(applicationReceivedOn)) {
		refuse("maternity_evening_application_date", "The application date is not a day");
	}
	if (!isDay(input.periodStart)) {
		refuse("statutory_finding_not_found", "This finding no longer exists");
	}
	return inRecordWriteTransaction("acknowledgeEveningException", db, input, async (tx, audit) => {
		await loadEmployeeInOrganization(tx, input);
		const timezone = await loadOrganizationTimezone(tx, organizationId);
		// After the lock: later than every ending and publication before it.
		const now = instantFromDate(dateFromInstant(systemClock.nowInstant()));
		const day = parsePlainDate(input.periodStart);
		const finding = (
			await evaluateEveningFindings(tx, {
				organizationId,
				timezone,
				now,
				employeeIds: [employeeId],
				window: { start: day.toString(), endExclusive: day.add({ days: 1 }).toString() },
			})
		).find((candidate) => candidate.subjectKey === input.subjectKey);
		const subject = finding ? statutoryAcknowledgementSubjectOf(finding) : null;
		if (!finding || !subject) {
			refuse("statutory_finding_not_found", "This finding no longer exists");
		}
		if (finding.inputFingerprint !== input.expectedFingerprint) {
			refuse("statutory_finding_changed", "The work changed since you reviewed it");
		}
		// The exception starts with the complete application: it documents no work before that day.
		const today = plainDateAt(now, timezone).toString();
		if (applicationReceivedOn > today || applicationReceivedOn > finding.periodStart) {
			refuse(
				"maternity_evening_application_date",
				"The application must have been received by today and by the day of the work",
			);
		}
		const facts = (
			await loadEveningExceptionFacts(tx, { organizationId, employeeIds: [employeeId] })
		).get(employeeId);
		const metadata = {
			willingness: true,
			medicalClearance: true,
			loneWorkRiskRuledOut: true,
			applicationReceivedOn,
			workDay: finding.periodStart,
		};
		const acknowledgedAt = dateFromInstant(now);
		// As coverage is judged: what would cover nothing is refused, and nothing else is.
		const endings = facts?.endings ?? [];
		if (
			endings.some((ending) => isEndedBy(ending, { acknowledgedAt, metadata }, finding, timezone))
		) {
			refuse("maternity_evening_ended", "The authority's decision on this application ends it");
		}
		const record = await recordStatutoryAcknowledgement(tx, {
			...subject,
			organizationId,
			actorUserId,
			inputFingerprint: finding.inputFingerprint,
			reason: CONDITIONS_CONFIRMED,
			metadata,
			// Another application, or one acknowledged after an ending, is another acknowledgement.
			revision: JSON.stringify([applicationReceivedOn, endings.map((ending) => ending.id).sort()]),
			acknowledgedAt,
		});
		// One that was recorded before is not recorded again, nor audited.
		if (!facts?.acknowledgements.some((known) => known.id === record.id)) {
			await audit.record(
				tx,
				auditEntry(AuditAction.STATUTORY_PROTECTION_EXCEPTION_RECORDED, input, record.id),
			);
		}
		return { id: record.id };
	});
}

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
