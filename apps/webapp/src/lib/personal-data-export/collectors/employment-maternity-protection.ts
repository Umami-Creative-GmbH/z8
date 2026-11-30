/**
 * Maternity protection in the Employment category (#2115, #2116, spec #2058): the effective periods
 * recorded for the employee, voided ones included, and her willingness declarations and revocations. In both export kinds: not withheld
 * data, the employee reads her own records. Only she and org admins can start an export of her
 * data, the same people who may read the records.
 */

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
