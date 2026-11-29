import { and, asc, eq, sql } from "drizzle-orm";
import { employee } from "@/db/schema";
import { employeeChild } from "@/db/schema/personal-details";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { EngagementKind } from "@/lib/engagement/engagement-kind";
import { isUuid } from "@/lib/validations/uuid";
import type { StoredEntryRecord } from "./bank-account-store";
import type { ChildValue } from "./child";
import { type ChildView, PersonalDetailsRefusal } from "./types";

/**
 * The children table (#2109), reached only through the personal details
 * module. Every query is scoped by organization and employee.
 */

type Reader = Pick<DatabaseClient, "select">;
type Writer = Pick<DatabaseClient, "insert">;
type Updater = Pick<DatabaseClient, "update">;
type Deleter = Pick<DatabaseClient, "delete">;

type Scope = { organizationId: string; employeeId: string };

const columns = {
	id: employeeChild.id,
	firstName: employeeChild.firstName,
	lastName: employeeChild.lastName,
	dateOfBirth: employeeChild.dateOfBirth,
	gender: employeeChild.gender,
};

function ofEmployee(scope: Scope) {
	return and(
		eq(employeeChild.organizationId, scope.organizationId),
		eq(employeeChild.employeeId, scope.employeeId),
	);
}

/**
 * Whether the employee has children in the organization: not as an External
 * Contractor (the engagement kind on the employee record, #1995), whose records
 * are kept but neither read nor written. `forWrite` keeps the employee row
 * share-locked until the transaction ends, so a conversion waits for the write.
 */
export async function holdsChildren(
	db: Reader,
	scope: Scope,
	options: { forWrite?: boolean } = {},
): Promise<boolean> {
	const query = db
		.select({ engagementKind: employee.engagementKind })
		.from(employee)
		.where(
			and(eq(employee.id, scope.employeeId), eq(employee.organizationId, scope.organizationId)),
		)
		.limit(1);
	const [row] = options.forWrite ? await query.for("share") : await query;
	return row !== undefined && row.engagementKind !== ("contractor" satisfies EngagementKind);
}

/** Refuses a child write or request for an External Contractor, who has no children. */
export async function refuseUnlessHoldsChildren(tx: Reader, scope: Scope): Promise<void> {
	if (!(await holdsChildren(tx, scope, { forWrite: true }))) {
		throw new PersonalDetailsRefusal(
			"external_contractor",
			"An External Contractor has no children",
		);
	}
}

/** The employee's children, oldest first. */
export async function loadChildren(db: Reader, scope: Scope): Promise<ChildView[]> {
	return db
		.select(columns)
		.from(employeeChild)
		.where(ofEmployee(scope))
		.orderBy(asc(employeeChild.dateOfBirth), asc(employeeChild.firstName), asc(employeeChild.id));
}

/**
 * The employee's children with who recorded each, oldest first, whatever the
 * engagement kind: for the personal data export (#2111). An External
 * Contractor's children are hidden in the app but still kept about them.
 */
export async function loadChildRecords(
	db: Reader,
	scope: Scope,
): Promise<(ChildView & StoredEntryRecord)[]> {
	return db
		.select({
			...columns,
			createdAt: employeeChild.createdAt,
			createdBy: employeeChild.createdBy,
			updatedAt: employeeChild.updatedAt,
			updatedBy: employeeChild.updatedBy,
		})
		.from(employeeChild)
		.where(ofEmployee(scope))
		.orderBy(asc(employeeChild.dateOfBirth), asc(employeeChild.firstName), asc(employeeChild.id));
}

/** One of the employee's children, or null; `lock` holds its row until the transaction ends. */
export async function loadChild(
	db: Reader,
	scope: Scope & { childId: string; lock?: boolean },
): Promise<ChildView | null> {
	if (!isUuid(scope.childId)) return null;
	const query = db
		.select(columns)
		.from(employeeChild)
		.where(and(ofEmployee(scope), eq(employeeChild.id, scope.childId)))
		.limit(1);
	const [row] = scope.lock ? await query.for("update") : await query;
	return row ?? null;
}

export async function insertChild(
	db: Writer,
	entry: Scope & { value: ChildValue; actorUserId: string },
): Promise<string> {
	const [row] = await db
		.insert(employeeChild)
		.values({
			organizationId: entry.organizationId,
			employeeId: entry.employeeId,
			...entry.value,
			createdBy: entry.actorUserId,
			updatedBy: entry.actorUserId,
		})
		.returning({ id: employeeChild.id });
	if (!row) throw new Error("The child was not recorded");
	return row.id;
}

/** Sets the given fields of one child; false when it is not recorded. */
export async function updateChild(
	db: Updater,
	entry: Scope & { childId: string; value: Partial<ChildValue>; actorUserId: string },
): Promise<boolean> {
	const updated = await db
		.update(employeeChild)
		.set({ ...entry.value, updatedBy: entry.actorUserId, updatedAt: sql`now()` })
		.where(and(ofEmployee(entry), eq(employeeChild.id, entry.childId)))
		.returning({ id: employeeChild.id });
	return updated.length === 1;
}

/** Deletes one child; false when it is not recorded. */
export async function deleteChild(
	db: Deleter,
	scope: Scope & { childId: string },
): Promise<boolean> {
	const deleted = await db
		.delete(employeeChild)
		.where(and(ofEmployee(scope), eq(employeeChild.id, scope.childId)))
		.returning({ id: employeeChild.id });
	return deleted.length === 1;
}
