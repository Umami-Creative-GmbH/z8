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
 * Every write goes through `record-write.ts`: locked against shifts going live, and committed with
 * its audit entry or not at all. A failed query names no value it bound (`value-free-failure.ts`).
 * Willingness to work in a waivable period is declared and revoked in `willingness-events.ts`.
 */
import { and, asc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { employeeMaternityProtection } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { currentTimestamp } from "@/lib/datetime/drizzle-adapter";
import { comparePlainDates, parsePlainDate } from "@/lib/datetime/temporal-core";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadEmployeeInOrganization } from "../employee-scope";
import type {
	MaternityProtectionRecordKind,
	MaternityWorkBanKind,
} from "./protection-record-kinds";
import { auditEntry, inRecordWriteTransaction } from "./record-write";
import { withoutBoundValues } from "./value-free-failure";
import { willingSpans } from "./willingness";
import {
	loadWillingnessEvents,
	loadWillingnessViews,
	readWillingnessEventsForExport,
	type WillingnessEventForExport,
	type WillingnessView,
} from "./willingness-events";
import type { WorkBanPeriod } from "./work-ban";
import type { LimitsPeriod } from "./working-time-limits";

type Reader = Pick<DatabaseClient, "select">;

export type MaternityProtectionRefusal = "statutory_invalid_range";

/** Longest work-ban period a record may cover: a typo must not ban work for decades. */
export const MATERNITY_RECORD_MAX_DAYS = 366;
/** Longest limits period: pregnancy and breastfeeding together outlast a year. */
export const MATERNITY_LIMITS_MAX_DAYS = 731;

/** A record as org admins and the employee herself read it. */
export interface MaternityProtectionRecordView {
	readonly id: string;
	readonly recordKind: MaternityProtectionRecordKind;
	readonly workBanKind: MaternityWorkBanKind | null;
	readonly startsOn: string;
	readonly endsOn: string;
	readonly createdAt: Date;
	readonly voidedAt: Date | null;
	/** The employee's willingness in a waivable work-ban period; null for any other record. */
	readonly willingness: WillingnessView | null;
}

function refuse(message: string, field?: string): never {
	throw new ValidationError({ message, refusal: "statutory_invalid_range", field });
}

function checkPeriod(startsOn: string, endsOn: string, maxDays: number): void {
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
	if (start.until(end).days + 1 > maxDays) {
		refuse(`A period covers at most ${maxDays} days`, "endsOn");
	}
}

interface RecordPeriod {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly actorUserId: string;
	readonly startsOn: string;
	readonly endsOn: string;
}

/** Records a work-ban period (both dates inclusive) for an employee of the organization. */
export async function recordMaternityWorkBan(
	db: Pick<DatabaseClient, "transaction">,
	input: RecordPeriod & { readonly banKind: MaternityWorkBanKind },
): Promise<{ id: string }> {
	checkPeriod(input.startsOn, input.endsOn, MATERNITY_RECORD_MAX_DAYS);
	return recordPeriod("recordMaternityWorkBan", db, input, {
		recordKind: "work_ban",
		workBanKind: input.banKind,
	});
}

/**
 * Records a limits period (both dates inclusive) for an employee of the organization: the §§ 4–6
 * limits apply on its days. It does not say whether she is pregnant or breastfeeding.
 */
export async function recordMaternityLimitsPeriod(
	db: Pick<DatabaseClient, "transaction">,
	input: RecordPeriod,
): Promise<{ id: string }> {
	checkPeriod(input.startsOn, input.endsOn, MATERNITY_LIMITS_MAX_DAYS);
	return recordPeriod("recordMaternityLimitsPeriod", db, input, {
		recordKind: "limits_period",
		workBanKind: null,
	});
}

function recordPeriod(
	operation: string,
	db: Pick<DatabaseClient, "transaction">,
	input: RecordPeriod,
	kind: Pick<MaternityProtectionRecordView, "recordKind" | "workBanKind">,
): Promise<{ id: string }> {
	return inRecordWriteTransaction(operation, db, input, async (tx, audit) => {
		await loadEmployeeInOrganization(tx, input);
		const [row] = await tx
			.insert(employeeMaternityProtection)
			.values({
				organizationId: input.organizationId,
				employeeId: input.employeeId,
				...kind,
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
	return withoutBoundValues("listMaternityProtectionRecords", async () => {
		const records = await db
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
			);
		const willingness = await loadWillingnessViews(
			db,
			input.organizationId,
			records.filter((record) => record.workBanKind === "waivable"),
		);
		return records.map((record) => ({
			...record,
			willingness: willingness.get(record.id) ?? null,
		}));
	});
}

/** A record with who entered and voided it, as the personal data export shows it. */
export interface MaternityProtectionRecordForExport extends Omit<
	MaternityProtectionRecordView,
	"willingness"
> {
	readonly createdBy: string;
	readonly voidedBy: string | null;
	/** Her declarations and revocations for it, in recording order. */
	readonly willingnessEvents: readonly WillingnessEventForExport[];
}

/**
 * The module's read for the personal data export. Not a viewer's read: the export pipeline has
 * decided who may export whose data (the employee herself, or an org admin).
 */
export async function readMaternityProtectionRecordsForExport(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<MaternityProtectionRecordForExport[]> {
	return withoutBoundValues("readMaternityProtectionRecordsForExport", async () => {
		const records = await db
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
			);
		const events = await readWillingnessEventsForExport(db, scope);
		return records.map((record) => ({
			...record,
			willingnessEvents: events.filter((event) => event.protectionRecordId === record.id),
		}));
	});
}

/** An employee's active protection records, as the monitors judge them. */
export interface ActiveProtection {
	/** With when she is willing to work in a waivable one. */
	readonly bans: readonly WorkBanPeriod[];
	readonly limits: readonly LimitsPeriod[];
}

/**
 * The active protection records of the employees, by employee (none: not in the map); with
 * `range`, only those touching its organization-local days `[from, until)`. The monitors' only read
 * of protection records.
 */
export async function loadActiveProtection(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly employeeIds: readonly string[];
		readonly range?: { readonly from: string; readonly until: string };
	},
): Promise<Map<string, ActiveProtection>> {
	const result = new Map<string, { bans: WorkBanPeriod[]; limits: LimitsPeriod[] }>();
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
	const rows = await withoutBoundValues("loadActiveProtection", async () =>
		db
			.select({
				id: employeeMaternityProtection.id,
				employeeId: employeeMaternityProtection.employeeId,
				recordKind: employeeMaternityProtection.recordKind,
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
					isNull(employeeMaternityProtection.voidedAt),
					...inRange,
				),
			)
			.orderBy(asc(employeeMaternityProtection.startsOn), asc(employeeMaternityProtection.id)),
	);
	const willingness = await loadWillingnessEvents(
		db,
		input.organizationId,
		rows.flatMap((row) => (row.workBanKind === "waivable" ? row.id : [])),
	);
	for (const row of rows) {
		const own = result.get(row.employeeId) ?? { bans: [], limits: [] };
		const { id, startsOn, endsOn } = row;
		if (row.recordKind === "limits_period") {
			own.limits.push({ id, startsOn, endsOn });
		} else if (row.workBanKind) {
			own.bans.push({
				id,
				banKind: row.workBanKind,
				startsOn,
				endsOn,
				willing: willingSpans(willingness.get(id) ?? []),
			});
		}
		result.set(row.employeeId, own);
	}
	return result;
}
