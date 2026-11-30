/**
 * Authorization records (#2121, spec #2058): an authority's time-limited decision that allows an employee
 * with a limits period overtime or night work (§ 29 Abs. 3 MuSchG). `authorization.ts` says what one covers.
 *
 * A record holds its scope, the authority, the day of its decision and the validity, and nothing else: no
 * reason, certificate, document or note. It is voided, never edited: a validity the authority shortened is
 * a void and a new record, which keeps work done in it covered. Published shifts are judged anew with it
 * and stay published.
 *
 * Callers authorize (`organizationAction` with `requires: "orgAdmin"`). Every write goes through
 * `record-write.ts`, so a publication sees a record whole or comes before it, and commits with its audit
 * entry of an opaque id. A failed query names no value it bound (`value-free-failure.ts`).
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { employeeMaternityAuthorization } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import {
	dateFromInstant,
	type PlainDate,
	comparePlainDates,
	parsePlainDate,
	plainDateAt,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { loadEmployeeInOrganization } from "../employee-scope";
import type { MaternityAuthorization } from "./authorization";
import {
	MATERNITY_AUTHORITY_MAX_LENGTH,
	MATERNITY_AUTHORIZATION_MAX_DAYS,
} from "./protection-record-kinds";
import { loadActiveProtection } from "./protection-records";
import { auditEntry, inRecordWriteTransaction, type RecordWrite } from "./record-write";
import { withoutBoundValues } from "./value-free-failure";

type Reader = Pick<DatabaseClient, "select">;

export type MaternityAuthorizationRefusal =
	/** Neither overtime nor night work. */
	| "maternity_authorization_scope"
	/** No authority, or too long a name. */
	| "maternity_authorization_authority"
	/** Not a day, or a decision after today. */
	| "maternity_authorization_decision"
	/** Not days, in the wrong order, before the decision, or too many. */
	| "maternity_authorization_validity"
	/** No limits period has a day of the validity. */
	| "maternity_authorization_no_limits_period";

export interface MaternityAuthorizationInput {
	readonly coversOvertime: boolean;
	readonly coversNightWork: boolean;
	readonly authority: string;
	/** `YYYY-MM-DD`. */
	readonly decidedOn: string;
	/** First and last day of the validity. */
	readonly validFrom: string;
	readonly validUntil: string;
}

/** An authorization as org admins read it. */
export interface MaternityAuthorizationView extends MaternityAuthorizationInput {
	readonly id: string;
	readonly createdAt: Date;
	readonly voidedAt: Date | null;
}

function refuse(refusal: MaternityAuthorizationRefusal, message: string): never {
	throw new ValidationError({ message, refusal });
}

function dayOf(value: string): PlainDate | null {
	try {
		return parsePlainDate(value);
	} catch {
		return null;
	}
}

/** Records an authorization for an employee of the organization. */
export async function recordMaternityAuthorization(
	db: Pick<DatabaseClient, "transaction">,
	input: RecordWrite & MaternityAuthorizationInput,
): Promise<{ id: string }> {
	const { organizationId, employeeId, coversOvertime, coversNightWork } = input;
	if (!coversOvertime && !coversNightWork) {
		refuse("maternity_authorization_scope", "Name what the authority allows");
	}
	const authority = input.authority.trim();
	if (authority.length === 0 || authority.length > MATERNITY_AUTHORITY_MAX_LENGTH) {
		refuse("maternity_authorization_authority", "Name the authority");
	}
	const decided = dayOf(input.decidedOn);
	if (!decided) refuse("maternity_authorization_decision", "The decision date is not a day");
	const from = dayOf(input.validFrom);
	const until = dayOf(input.validUntil);
	if (
		!from ||
		!until ||
		comparePlainDates(from, until) > 0 ||
		comparePlainDates(decided, from) > 0 ||
		from.until(until).days + 1 > MATERNITY_AUTHORIZATION_MAX_DAYS
	) {
		refuse(
			"maternity_authorization_validity",
			"The validity must start on or after the decision date and end on or after its start",
		);
	}
	return inRecordWriteTransaction("recordMaternityAuthorization", db, input, async (tx, audit) => {
		await loadEmployeeInOrganization(tx, input);
		const timezone = await loadOrganizationTimezone(tx, organizationId);
		const now = systemClock.nowInstant();
		if (comparePlainDates(decided, plainDateAt(now, timezone)) > 0) {
			refuse("maternity_authorization_decision", "The decision must have been made by today");
		}
		const protection = await loadActiveProtection(tx, {
			organizationId,
			employeeIds: [employeeId],
			range: { from: from.toString(), until: until.add({ days: 1 }).toString() },
		});
		if (!protection.get(employeeId)?.limits.length) {
			refuse(
				"maternity_authorization_no_limits_period",
				"The employee has no limits period in the validity",
			);
		}
		const [row] = await tx
			.insert(employeeMaternityAuthorization)
			.values({
				organizationId,
				employeeId,
				coversOvertime,
				coversNightWork,
				authority,
				decidedOn: decided.toString(),
				validFrom: from.toString(),
				validUntil: until.toString(),
				createdBy: input.actorUserId,
				createdAt: dateFromInstant(now),
			})
			.returning({ id: employeeMaternityAuthorization.id });
		await audit.record(
			tx,
			auditEntry(AuditAction.STATUTORY_PROTECTION_EXCEPTION_RECORDED, input, row.id),
		);
		return row;
	});
}

/** Voids an active authorization of the employee; refuses with `NotFoundError` otherwise. */
export async function voidMaternityAuthorization(
	db: Pick<DatabaseClient, "transaction">,
	input: RecordWrite & { readonly authorizationId: string },
): Promise<void> {
	await inRecordWriteTransaction("voidMaternityAuthorization", db, input, async (tx, audit) => {
		const rows = await tx
			.update(employeeMaternityAuthorization)
			.set({
				voidedAt: dateFromInstant(systemClock.nowInstant()),
				voidedBy: input.actorUserId,
			})
			.where(
				and(
					eq(employeeMaternityAuthorization.id, input.authorizationId),
					eq(employeeMaternityAuthorization.organizationId, input.organizationId),
					eq(employeeMaternityAuthorization.employeeId, input.employeeId),
					isNull(employeeMaternityAuthorization.voidedAt),
				),
			)
			.returning({ id: employeeMaternityAuthorization.id });
		if (rows.length === 0) {
			throw new NotFoundError({
				message: "Record not found",
				entityType: "statutory_context",
				entityId: input.authorizationId,
			});
		}
		await audit.record(
			tx,
			auditEntry(AuditAction.STATUTORY_PROTECTION_EXCEPTION_VOIDED, input, input.authorizationId),
		);
	});
}

const selectAuthorizations = (
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
) =>
	db
		.select({
			id: employeeMaternityAuthorization.id,
			coversOvertime: employeeMaternityAuthorization.coversOvertime,
			coversNightWork: employeeMaternityAuthorization.coversNightWork,
			authority: employeeMaternityAuthorization.authority,
			decidedOn: employeeMaternityAuthorization.decidedOn,
			validFrom: employeeMaternityAuthorization.validFrom,
			validUntil: employeeMaternityAuthorization.validUntil,
			createdAt: employeeMaternityAuthorization.createdAt,
			createdBy: employeeMaternityAuthorization.createdBy,
			voidedAt: employeeMaternityAuthorization.voidedAt,
			voidedBy: employeeMaternityAuthorization.voidedBy,
		})
		.from(employeeMaternityAuthorization)
		.where(
			and(
				eq(employeeMaternityAuthorization.organizationId, scope.organizationId),
				eq(employeeMaternityAuthorization.employeeId, scope.employeeId),
			),
		)
		.orderBy(
			asc(employeeMaternityAuthorization.validFrom),
			asc(employeeMaternityAuthorization.createdAt),
		);

/** The employee's authorizations, voided ones included, by the start of their validity. */
export async function listMaternityAuthorizations(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<MaternityAuthorizationView[]> {
	return withoutBoundValues("listMaternityAuthorizations", async () => {
		// Another organization's employee is not found, not an empty list.
		await loadEmployeeInOrganization(db, scope);
		const rows = await selectAuthorizations(db, scope);
		return rows.map(({ createdBy: _, voidedBy: __, ...view }) => view);
	});
}

/** An authorization with who recorded and voided it, as the personal data export shows it. */
export interface MaternityAuthorizationForExport extends MaternityAuthorizationView {
	readonly createdBy: string;
	readonly voidedBy: string | null;
}

/** All of the employee's authorizations. Not a viewer's read, like the records' one. */
export async function readMaternityAuthorizationsForExport(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<MaternityAuthorizationForExport[]> {
	return withoutBoundValues("readMaternityAuthorizationsForExport", async () =>
		selectAuthorizations(db, scope),
	);
}

/** The active authorizations of the employees, by employee: the monitors' only read of them. */
export async function loadActiveAuthorizations(
	db: Reader,
	input: { readonly organizationId: string; readonly employeeIds: readonly string[] },
): Promise<Map<string, readonly MaternityAuthorization[]>> {
	const result = new Map<string, MaternityAuthorization[]>();
	if (input.employeeIds.length === 0) return result;
	const rows = await withoutBoundValues("loadActiveAuthorizations", async () =>
		db
			.select({
				id: employeeMaternityAuthorization.id,
				employeeId: employeeMaternityAuthorization.employeeId,
				coversOvertime: employeeMaternityAuthorization.coversOvertime,
				coversNightWork: employeeMaternityAuthorization.coversNightWork,
				validFrom: employeeMaternityAuthorization.validFrom,
				validUntil: employeeMaternityAuthorization.validUntil,
				recordedAt: employeeMaternityAuthorization.createdAt,
				recordedBy: employeeMaternityAuthorization.createdBy,
			})
			.from(employeeMaternityAuthorization)
			.where(
				and(
					eq(employeeMaternityAuthorization.organizationId, input.organizationId),
					// Sorted, so callers passing the same employees share one memoized read.
					inArray(
						employeeMaternityAuthorization.employeeId,
						[...new Set(input.employeeIds)].sort(),
					),
					isNull(employeeMaternityAuthorization.voidedAt),
				),
			)
			.orderBy(
				asc(employeeMaternityAuthorization.validFrom),
				asc(employeeMaternityAuthorization.id),
			),
	);
	for (const { employeeId, ...authorization } of rows) {
		const own = result.get(employeeId) ?? [];
		own.push(authorization);
		result.set(employeeId, own);
	}
	return result;
}
