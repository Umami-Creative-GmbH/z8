/**
 * Maternity protection records (#2115, spec #2058): statutory context an org admin enters for an
 * employee. Org-admin data: callers authorize (`organizationAction` with `requires: "orgAdmin"`)
 * before writing or reading another employee's records; the employee reads her own.
 *
 * A record holds its kind and effective dates and nothing else: no due date, birth date, pregnancy
 * week, diagnosis, certificate or note, and a void records who and when, never why. It is voided,
 * never edited: a changed date is a void and a new record. Z8 computes no period; the form only
 * shows the statutory durations as guidance.
 *
 * Every write runs in its own transaction, waits for shifts of the employee that are just going
 * live (`protection-lock.ts`) and commits with its audit entry or not at all. The entry holds event
 * type, actor, time and the record id alone. A failed query names no value it bound
 * (`value-free-failure.ts`).
 */
import { and, asc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { employeeMaternityProtection } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { type AuditTrail, withAuditTrail } from "@/lib/audit-trail";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import { comparePlainDates, parsePlainDate } from "@/lib/datetime/temporal-core";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadEmployeeInOrganization } from "../employee-scope";
import type {
	MaternityProtectionRecordKind,
	MaternityWorkBanKind,
} from "./protection-record-kinds";
import { lockProtectionRecordsForWrite } from "./protection-lock";
import { withoutBoundValues } from "./value-free-failure";
import type { WorkBanPeriod } from "./work-ban";

type Reader = Pick<DatabaseClient, "select">;
type Transaction = Parameters<Parameters<DatabaseClient["transaction"]>[0]>[0];

export type MaternityProtectionRefusal = "statutory_invalid_range";

/** Longest period a record may cover: a typo must not ban work for decades. */
export const MATERNITY_RECORD_MAX_DAYS = 366;

/** A record as org admins and the employee herself read it. */
export interface MaternityProtectionRecordView {
	readonly id: string;
	readonly recordKind: MaternityProtectionRecordKind;
	readonly workBanKind: MaternityWorkBanKind | null;
	readonly startsOn: string;
	readonly endsOn: string;
	readonly createdAt: Date;
	readonly voidedAt: Date | null;
}

function refuse(message: string, field?: string): never {
	throw new ValidationError({ message, refusal: "statutory_invalid_range", field });
}

function checkPeriod(startsOn: string, endsOn: string): void {
	let start: ReturnType<typeof parsePlainDate>;
	let end: ReturnType<typeof parsePlainDate>;
	try {
		start = parsePlainDate(startsOn);
		end = parsePlainDate(endsOn);
	} catch {
		refuse("Dates must use YYYY-MM-DD");
	}
	if (comparePlainDates(start, end) > 0) {
		refuse("The end date must not be before the start date", "endsOn");
	}
	if (start.until(end).days + 1 > MATERNITY_RECORD_MAX_DAYS) {
		refuse(`A period covers at most ${MATERNITY_RECORD_MAX_DAYS} days`, "endsOn");
	}
}

interface RecordWrite {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly actorUserId: string;
}

/** The one way records are written: locked, audited, all or nothing, with a value-free failure. */
async function inRecordWriteTransaction<T>(
	operation: string,
	db: Pick<DatabaseClient, "transaction">,
	scope: RecordWrite,
	write: (tx: Transaction, audit: AuditTrail) => Promise<T>,
): Promise<T> {
	return withoutBoundValues(operation, () =>
		withAuditTrail((audit) =>
			db.transaction(async (tx) => {
				await lockProtectionRecordsForWrite(tx, scope);
				return write(tx, audit);
			}),
		),
	);
}

/** No employee, dates, kind or reason: only who did what to which record. */
function auditEntry(
	action:
		| AuditAction.STATUTORY_PROTECTION_RECORD_CREATED
		| AuditAction.STATUTORY_PROTECTION_RECORD_VOIDED,
	write: RecordWrite,
	recordId: string,
) {
	return {
		organizationId: write.organizationId,
		action,
		actorUserId: write.actorUserId,
		targetType: "statutory_context" as const,
		targetId: recordId,
	};
}

/** Records a work-ban period (both dates inclusive) for an employee of the organization. */
export async function recordMaternityWorkBan(
	db: Pick<DatabaseClient, "transaction">,
	input: {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly actorUserId: string;
		readonly banKind: MaternityWorkBanKind;
		readonly startsOn: string;
		readonly endsOn: string;
	},
): Promise<{ id: string }> {
	checkPeriod(input.startsOn, input.endsOn);
	return inRecordWriteTransaction("recordMaternityWorkBan", db, input, async (tx, audit) => {
		await loadEmployeeInOrganization(tx, input);
		const [row] = await tx
			.insert(employeeMaternityProtection)
			.values({
				organizationId: input.organizationId,
				employeeId: input.employeeId,
				recordKind: "work_ban",
				workBanKind: input.banKind,
				startsOn: input.startsOn,
				endsOn: input.endsOn,
				createdBy: input.actorUserId,
			})
			.returning({ id: employeeMaternityProtection.id });
		await audit.record(
			tx,
			auditEntry(AuditAction.STATUTORY_PROTECTION_RECORD_CREATED, input, row.id),
		);
		return row;
	});
}

/** Voids an active record of the employee; refuses with `NotFoundError` otherwise. */
export async function voidMaternityProtectionRecord(
	db: Pick<DatabaseClient, "transaction">,
	input: {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly recordId: string;
		readonly actorUserId: string;
	},
): Promise<void> {
	await inRecordWriteTransaction("voidMaternityProtectionRecord", db, input, async (tx, audit) => {
		const rows = await tx
			.update(employeeMaternityProtection)
			.set({ voidedAt: currentTimestamp(), voidedBy: input.actorUserId })
			.where(
				and(
					eq(employeeMaternityProtection.id, input.recordId),
					eq(employeeMaternityProtection.organizationId, input.organizationId),
					eq(employeeMaternityProtection.employeeId, input.employeeId),
					isNull(employeeMaternityProtection.voidedAt),
				),
			)
			.returning({ id: employeeMaternityProtection.id });
		if (rows.length === 0) {
			throw new NotFoundError({
				message: "Record not found",
				entityType: "statutory_context",
				entityId: input.recordId,
			});
		}
		await audit.record(
			tx,
			auditEntry(AuditAction.STATUTORY_PROTECTION_RECORD_VOIDED, input, input.recordId),
		);
	});
}

/** The employee's records, voided ones included, by start date (newest last). */
export async function listMaternityProtectionRecords(
	db: Reader,
	input: { readonly organizationId: string; readonly employeeId: string },
): Promise<MaternityProtectionRecordView[]> {
	return withoutBoundValues("listMaternityProtectionRecords", async () =>
		db
			.select({
				id: employeeMaternityProtection.id,
				recordKind: employeeMaternityProtection.recordKind,
				workBanKind: employeeMaternityProtection.workBanKind,
				startsOn: employeeMaternityProtection.startsOn,
				endsOn: employeeMaternityProtection.endsOn,
				createdAt: employeeMaternityProtection.createdAt,
				voidedAt: employeeMaternityProtection.voidedAt,
			})
			.from(employeeMaternityProtection)
			.where(
				and(
					eq(employeeMaternityProtection.organizationId, input.organizationId),
					eq(employeeMaternityProtection.employeeId, input.employeeId),
				),
			)
			.orderBy(
				asc(employeeMaternityProtection.startsOn),
				asc(employeeMaternityProtection.createdAt),
			),
	);
}

/** A record with who entered and voided it, as the personal data export shows it. */
export interface MaternityProtectionRecordForExport extends MaternityProtectionRecordView {
	readonly createdBy: string;
	readonly voidedBy: string | null;
}

/**
 * The module's read for the personal data export. Not a viewer's read: the export pipeline has
 * decided who may export whose data (the employee herself, or an org admin).
 */
export async function readMaternityProtectionRecordsForExport(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<MaternityProtectionRecordForExport[]> {
	return withoutBoundValues("readMaternityProtectionRecordsForExport", async () =>
		db
			.select({
				id: employeeMaternityProtection.id,
				recordKind: employeeMaternityProtection.recordKind,
				workBanKind: employeeMaternityProtection.workBanKind,
				startsOn: employeeMaternityProtection.startsOn,
				endsOn: employeeMaternityProtection.endsOn,
				createdAt: employeeMaternityProtection.createdAt,
				createdBy: employeeMaternityProtection.createdBy,
				voidedAt: employeeMaternityProtection.voidedAt,
				voidedBy: employeeMaternityProtection.voidedBy,
			})
			.from(employeeMaternityProtection)
			.where(
				and(
					eq(employeeMaternityProtection.organizationId, scope.organizationId),
					eq(employeeMaternityProtection.employeeId, scope.employeeId),
				),
			)
			.orderBy(
				asc(employeeMaternityProtection.startsOn),
				asc(employeeMaternityProtection.createdAt),
			),
	);
}

/**
 * The active work-ban periods of the employees, by employee; with `range`, only those touching its
 * organization-local days `[from, until)`. The monitors' only read of protection records.
 */
export async function loadActiveWorkBans(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		readonly range?: { readonly from: string; readonly until: string };
	},
): Promise<Map<string, WorkBanPeriod[]>> {
	const result = new Map<string, WorkBanPeriod[]>();
	if (input.employeeIds.length === 0) return result;
	const inRange = input.range
		? [
				lte(
					employeeMaternityProtection.startsOn,
					parsePlainDate(input.range.until).subtract({ days: 1 }).toString(),
				),
				gte(employeeMaternityProtection.endsOn, input.range.from),
			]
		: [];
	const rows = await withoutBoundValues("loadActiveWorkBans", async () =>
		db
			.select({
				id: employeeMaternityProtection.id,
				employeeId: employeeMaternityProtection.employeeId,
				workBanKind: employeeMaternityProtection.workBanKind,
				startsOn: employeeMaternityProtection.startsOn,
				endsOn: employeeMaternityProtection.endsOn,
			})
			.from(employeeMaternityProtection)
			.where(
				and(
					eq(employeeMaternityProtection.organizationId, input.organizationId),
					// Sorted, so callers passing the same employees share one memoized read.
					inArray(employeeMaternityProtection.employeeId, [...new Set(input.employeeIds)].sort()),
					eq(employeeMaternityProtection.recordKind, "work_ban"),
					isNull(employeeMaternityProtection.voidedAt),
					...inRange,
				),
			)
			.orderBy(asc(employeeMaternityProtection.startsOn), asc(employeeMaternityProtection.id)),
	);
	for (const row of rows) {
		if (!row.workBanKind) continue;
		const bans = result.get(row.employeeId) ?? [];
		bans.push({
			id: row.id,
			banKind: row.workBanKind,
			startsOn: row.startsOn,
			endsOn: row.endsOn,
		});
		result.set(row.employeeId, bans);
	}
	return result;
}
