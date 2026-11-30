/**
 * What ends an evening exception (#2119, spec #2058): the authority's refusal or provisional
 * prohibition (§ 28 MuSchG), recorded by an org admin for an employee with a limits period. It ends
 * what `evening-exception.ts` says, from its recording on. One entered in error, or lifted by the
 * authority, is withdrawn, never edited; what it ended applies again from then on.
 *
 * Callers authorize (`organizationAction` with `requires: "orgAdmin"`). Every write goes through
 * `record-write.ts`, so a publication in progress finishes first and its shifts are judged with the
 * ending afterwards; nothing is unpublished.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { employeeMaternityEveningEnding } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { dateFromInstant, systemClock } from "@/lib/datetime/temporal-core";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { loadEmployeeInOrganization } from "../employee-scope";
import type { MaternityEveningEndingKind } from "./protection-record-kinds";
import { loadActiveProtection } from "./protection-records";
import { auditEntry, inRecordWriteTransaction, type RecordWrite } from "./record-write";
import { withoutBoundValues } from "./value-free-failure";

type Reader = Pick<DatabaseClient, "select">;

/** The employee has no limits period, so no evening exception either. */
export type MaternityEveningEndingRefusal = "maternity_evening_no_limits_period";

/** An ending as org admins read it. */
export interface EveningEndingView {
	readonly id: string;
	readonly endingKind: MaternityEveningEndingKind;
	readonly recordedAt: Date;
	readonly withdrawnAt: Date | null;
}

export async function recordEveningEnding(
	db: Pick<DatabaseClient, "transaction">,
	input: RecordWrite & { readonly endingKind: MaternityEveningEndingKind },
): Promise<{ id: string }> {
	return inRecordWriteTransaction("recordEveningEnding", db, input, async (tx, audit) => {
		await loadEmployeeInOrganization(tx, input);
		const protection = await loadActiveProtection(tx, {
			organizationId: input.organizationId,
			employeeIds: [input.employeeId],
		});
		if (!protection.get(input.employeeId)?.limits.length) {
			throw new ValidationError({
				message: "The employee has no limits period",
				refusal: "maternity_evening_no_limits_period" satisfies MaternityEveningEndingRefusal,
			});
		}
		const [row] = await tx
			.insert(employeeMaternityEveningEnding)
			.values({
				organizationId: input.organizationId,
				employeeId: input.employeeId,
				endingKind: input.endingKind,
				createdBy: input.actorUserId,
				// After the lock: later than every acknowledgement and publication before it.
				createdAt: dateFromInstant(systemClock.nowInstant()),
			})
			.returning({ id: employeeMaternityEveningEnding.id });
		await audit.record(
			tx,
			auditEntry(AuditAction.STATUTORY_PROTECTION_EXCEPTION_ENDED, input, row.id),
		);
		return row;
	});
}

/** Withdraws an ending in force; refuses with `NotFoundError` otherwise. */
export async function withdrawEveningEnding(
	db: Pick<DatabaseClient, "transaction">,
	input: RecordWrite & { readonly endingId: string },
): Promise<void> {
	await inRecordWriteTransaction("withdrawEveningEnding", db, input, async (tx, audit) => {
		const rows = await tx
			.update(employeeMaternityEveningEnding)
			.set({
				voidedAt: dateFromInstant(systemClock.nowInstant()),
				voidedBy: input.actorUserId,
			})
			.where(
				and(
					eq(employeeMaternityEveningEnding.id, input.endingId),
					eq(employeeMaternityEveningEnding.organizationId, input.organizationId),
					eq(employeeMaternityEveningEnding.employeeId, input.employeeId),
					isNull(employeeMaternityEveningEnding.voidedAt),
				),
			)
			.returning({ id: employeeMaternityEveningEnding.id });
		if (rows.length === 0) {
			throw new NotFoundError({
				message: "Record not found",
				entityType: "statutory_context",
				entityId: input.endingId,
			});
		}
		await audit.record(
			tx,
			auditEntry(
				AuditAction.STATUTORY_PROTECTION_EXCEPTION_ENDING_WITHDRAWN,
				input,
				input.endingId,
			),
		);
	});
}

const selectEndings = (
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
) =>
	db
		.select({
			id: employeeMaternityEveningEnding.id,
			endingKind: employeeMaternityEveningEnding.endingKind,
			recordedAt: employeeMaternityEveningEnding.createdAt,
			recordedBy: employeeMaternityEveningEnding.createdBy,
			withdrawnAt: employeeMaternityEveningEnding.voidedAt,
			withdrawnBy: employeeMaternityEveningEnding.voidedBy,
		})
		.from(employeeMaternityEveningEnding)
		.where(
			and(
				eq(employeeMaternityEveningEnding.organizationId, scope.organizationId),
				eq(employeeMaternityEveningEnding.employeeId, scope.employeeId),
			),
		)
		.orderBy(asc(employeeMaternityEveningEnding.createdAt));

/** The employee's endings, withdrawn ones included, with the zone their times are shown in. */
export async function listEveningEndings(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<{ readonly timezone: string; readonly endings: EveningEndingView[] }> {
	return withoutBoundValues("listEveningEndings", async () => {
		await loadEmployeeInOrganization(db, scope);
		const rows = await selectEndings(db, scope);
		return {
			timezone: await loadOrganizationTimezone(db, scope.organizationId),
			endings: rows.map(({ recordedBy: _, withdrawnBy: __, ...ending }) => ending),
		};
	});
}

/** An ending with who recorded and withdrew it, as the personal data export shows it. */
export interface EveningEndingForExport extends EveningEndingView {
	readonly recordedBy: string;
	readonly withdrawnBy: string | null;
}

/** All of the employee's endings. Not a viewer's read, like the records' one. */
export async function readEveningEndingsForExport(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<EveningEndingForExport[]> {
	return withoutBoundValues("readEveningEndingsForExport", async () => selectEndings(db, scope));
}
