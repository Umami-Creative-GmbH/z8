/**
 * Maternity protection in the Employment category (#2115, #2116, spec #2058): the effective periods
 * recorded for the employee, voided ones included, her willingness declarations and revocations, and the
 * evening exceptions acknowledged for her with the authority's decisions that end them (#2119), and the
 * Sunday and public-holiday exceptions (#2120), and the authority's authorizations (#2121). In both export kinds: not withheld
 * data, the employee reads her own records. Only she and org admins can start an export of her
 * data, the same people who may read the records.
 */

import type { MaternityAuthorizationForExport } from "@/lib/statutory/maternity/authorization-records";
import type { EveningEndingForExport } from "@/lib/statutory/maternity/evening-exception-endings";
import type { EveningExceptionForExport } from "@/lib/statutory/maternity/evening-exception-review";
import type { SundayHolidayExceptionForExport } from "@/lib/statutory/maternity/sunday-holiday-exception-review";
import type { MaternityProtectionRecordForExport } from "@/lib/statutory/maternity/protection-records";
import { type PersonalDataPart, tablePart } from "../collector";
import { instantText, type NameLookup } from "../values";

export function maternityProtectionUserIds(
	records: readonly MaternityProtectionRecordForExport[],
): (string | null)[] {
	return records.flatMap((record) => [
		record.createdBy,
		record.voidedBy,
		...record.willingnessEvents.map((event) => event.recordedBy),
	]);
}

export function maternityProtectionPart(
	records: readonly MaternityProtectionRecordForExport[],
	byUser: NameLookup,
): PersonalDataPart {
	return tablePart(
		"maternity_protection_records",
		[
			"record_kind",
			"work_ban_kind",
			"starts_on",
			"ends_on",
			"created_at",
			"created_by",
			"voided_at",
			"voided_by",
		],
		records.map((record) => ({
			record_kind: record.recordKind,
			work_ban_kind: record.workBanKind,
			starts_on: record.startsOn,
			ends_on: record.endsOn,
			created_at: instantText(record.createdAt),
			created_by: byUser(record.createdBy),
			voided_at: instantText(record.voidedAt),
			voided_by: byUser(record.voidedBy),
		})),
	);
}

export function maternityWillingnessPart(
	records: readonly MaternityProtectionRecordForExport[],
	byUser: NameLookup,
): PersonalDataPart {
	return tablePart(
		"maternity_willingness_events",
		[
			"event_kind",
			"period_starts_on",
			"period_ends_on",
			"effective_at",
			"provenance",
			"recorded_at",
			"recorded_by",
		],
		records.flatMap((record) =>
			record.willingnessEvents.map((event) => ({
				event_kind: event.eventKind,
				period_starts_on: record.startsOn,
				period_ends_on: record.endsOn,
				effective_at: instantText(event.effectiveAt),
				provenance: event.provenance,
				recorded_at: instantText(event.recordedAt),
				recorded_by: byUser(event.recordedBy),
			})),
		),
	);
}

export interface EveningExceptionsForExport {
	readonly exceptions: readonly EveningExceptionForExport[];
	readonly endings: readonly EveningEndingForExport[];
}

export function eveningExceptionUserIds({
	exceptions,
	endings,
}: EveningExceptionsForExport): (string | null)[] {
	return [
		...exceptions.map((exception) => exception.acknowledgedBy),
		...endings.flatMap((ending) => [ending.recordedBy, ending.withdrawnBy]),
	];
}

export function eveningExceptionParts(
	{ exceptions, endings }: EveningExceptionsForExport,
	byUser: NameLookup,
): PersonalDataPart[] {
	return [
		tablePart(
			"maternity_evening_exceptions",
			[
				"work_day",
				"willingness",
				"medical_clearance",
				"lone_work_risk_ruled_out",
				"application_received_on",
				"acknowledged_at",
				"acknowledged_by",
			],
			exceptions.map((exception) => ({
				work_day: exception.workDay,
				willingness: exception.willingness,
				medical_clearance: exception.medicalClearance,
				lone_work_risk_ruled_out: exception.loneWorkRiskRuledOut,
				application_received_on: exception.applicationReceivedOn,
				acknowledged_at: instantText(exception.acknowledgedAt),
				acknowledged_by: byUser(exception.acknowledgedBy),
			})),
		),
		tablePart(
			"maternity_evening_exception_endings",
			["ending_kind", "recorded_at", "recorded_by", "withdrawn_at", "withdrawn_by"],
			endings.map((ending) => ({
				ending_kind: ending.endingKind,
				recorded_at: instantText(ending.recordedAt),
				recorded_by: byUser(ending.recordedBy),
				withdrawn_at: instantText(ending.withdrawnAt),
				withdrawn_by: byUser(ending.withdrawnBy),
			})),
		),
	];
}

export const maternityAuthorizationUserIds = (
	authorizations: readonly MaternityAuthorizationForExport[],
): (string | null)[] =>
	authorizations.flatMap((authorization) => [authorization.createdBy, authorization.voidedBy]);

export function maternityAuthorizationPart(
	authorizations: readonly MaternityAuthorizationForExport[],
	byUser: NameLookup,
): PersonalDataPart {
	return tablePart(
		"maternity_authorizations",
		[
			"covers_overtime",
			"covers_night_work",
			"authority",
			"decided_on",
			"valid_from",
			"valid_until",
			"created_at",
			"created_by",
			"voided_at",
			"voided_by",
		],
		authorizations.map((authorization) => ({
			covers_overtime: authorization.coversOvertime,
			covers_night_work: authorization.coversNightWork,
			authority: authorization.authority,
			decided_on: authorization.decidedOn,
			valid_from: authorization.validFrom,
			valid_until: authorization.validUntil,
			created_at: instantText(authorization.createdAt),
			created_by: byUser(authorization.createdBy),
			voided_at: instantText(authorization.voidedAt),
			voided_by: byUser(authorization.voidedBy),
		})),
	);
}

export function sundayHolidayExceptionPart(
	exceptions: readonly SundayHolidayExceptionForExport[],
	byUser: NameLookup,
): PersonalDataPart {
	return tablePart(
		"maternity_sunday_holiday_exceptions",
		[
			"work_day",
			"willingness",
			"lone_work_risk_ruled_out",
			"arbzg_ground",
			"acknowledged_at",
			"acknowledged_by",
		],
		exceptions.map((exception) => ({
			work_day: exception.workDay,
			willingness: exception.willingness,
			lone_work_risk_ruled_out: exception.loneWorkRiskRuledOut,
			arbzg_ground: exception.arbzgGround,
			acknowledged_at: instantText(exception.acknowledgedAt),
			acknowledged_by: byUser(exception.acknowledgedBy),
		})),
	);
}
