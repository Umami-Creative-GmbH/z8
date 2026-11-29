import "server-only";

import { and, asc, desc, eq } from "drizzle-orm";
import type { db as applicationDatabase } from "@/db";
import { personalDetailsChangeRequest } from "@/db/schema/personal-details";
import { type Instant, dateFromInstant } from "@/lib/datetime/temporal-core";
import { HEALTH_INSURANCE_KINDS, type HealthInsuranceValue } from "./health-insurance";
import { CHILD_GENDERS, type ChildValue } from "./child";
import type { HomeAddressValue } from "./home-address";
import { PERSONAL_DETAILS_REQUEST_PARTS, type PersonalDetailsRequestStatus } from "./types";
import type { BankAccountValue } from "./validation";

/*
 * Table access for personal details change requests (#2072). Internal to the
 * personal details module: only the change request files (`change-requests.ts`
 * and the files split from it) and the export read (`export-read.ts`) call it.
 */

type Database = typeof applicationDatabase;
type Client = Pick<Database, "select" | "insert" | "update">;

/** A dated part's request with the shape of its values, from its valid-from. */
export type DatedChangeRequestValues = (
	| {
			part: "bank_account";
			original: BankAccountValue | null;
			proposed: BankAccountValue;
	  }
	| {
			part: "health_insurance";
			original: HealthInsuranceValue | null;
			proposed: HealthInsuranceValue;
	  }
	| {
			part: "home_address";
			original: HomeAddressValue | null;
			proposed: HomeAddressValue;
	  }
) & { validFrom: string; childAction: null; childId: null };

/**
 * A child request (#2109): one action on one child, with no valid-from. A
 * correction or removal names its child and keeps the child as recorded when
 * asked (`original`), so it stays readable once the child is removed. An
 * addition names the child it created once approved, and none before.
 */
export type ChildChangeRequestValues = { part: "child"; validFrom: null } & (
	| { childAction: "add"; childId: string | null; original: null; proposed: ChildValue }
	| { childAction: "correct"; childId: string; original: ChildValue; proposed: ChildValue }
	| { childAction: "remove"; childId: string; original: ChildValue; proposed: null }
);

/** A request's part with the shape of its values. */
export type ChangeRequestValues = DatedChangeRequestValues | ChildChangeRequestValues;

export type StoredChangeRequest = ChangeRequestValues & {
	id: string;
	organizationId: string;
	employeeId: string;
	status: PersonalDetailsRequestStatus;
	/** The employee's note; always given for a child removal. */
	reason: string | null;
	approvalWorkflowId: string | null;
	submittedBy: string;
	createdAt: Date;
	decidedAt: Date | null;
	decidedBy: string | null;
	decisionReason: string | null;
	selfApproved: boolean;
};

type Row = typeof personalDetailsChangeRequest.$inferSelect;

function bankAccountValue(value: unknown): BankAccountValue {
	const record = value as Record<string, unknown>;
	return {
		accountHolder: String(record.accountHolder),
		iban: String(record.iban),
		bic: typeof record.bic === "string" ? record.bic : null,
	};
}

function healthInsuranceValue(value: unknown): HealthInsuranceValue {
	const record = value as Record<string, unknown>;
	const kind = HEALTH_INSURANCE_KINDS.find((candidate) => candidate === record.kind);
	if (!kind) throw new Error("A stored health insurance request has no valid kind");
	return {
		kind,
		insurerName: String(record.insurerName),
		betriebsnummer: typeof record.betriebsnummer === "string" ? record.betriebsnummer : null,
	};
}

function optionalText(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function homeAddressValue(value: unknown): HomeAddressValue {
	const record = value as Record<string, unknown>;
	return {
		street: optionalText(record.street),
		additionalLine: optionalText(record.additionalLine),
		postalCode: String(record.postalCode),
		city: String(record.city),
		country: String(record.country),
	};
}

function childValue(value: unknown): ChildValue {
	const record = value as Record<string, unknown>;
	return {
		firstName: String(record.firstName),
		lastName: optionalText(record.lastName),
		dateOfBirth: String(record.dateOfBirth),
		gender: CHILD_GENDERS.find((candidate) => candidate === record.gender) ?? null,
	};
}

function childValuesOf(row: Row): ChildChangeRequestValues {
	const captured = row.original ? childValue(row.original) : null;
	if (row.childAction === "add" && row.proposed) {
		return {
			part: "child",
			validFrom: null,
			childAction: "add",
			childId: row.childId,
			original: null,
			proposed: childValue(row.proposed),
		};
	}
	if (row.childAction === "correct" && row.childId && captured && row.proposed) {
		return {
			part: "child",
			validFrom: null,
			childAction: "correct",
			childId: row.childId,
			original: captured,
			proposed: childValue(row.proposed),
		};
	}
	if (row.childAction === "remove" && row.childId && captured) {
		return {
			part: "child",
			validFrom: null,
			childAction: "remove",
			childId: row.childId,
			original: captured,
			proposed: null,
		};
	}
	throw new Error("A stored child request has no valid action");
}

/** The row's values, decoded by its part. */
function valuesOf(row: Row): ChangeRequestValues {
	if (row.part === "child") return childValuesOf(row);
	if (row.validFrom === null || row.proposed === null) {
		throw new Error("A stored personal details request has no valid-from or value");
	}
	const dated = { validFrom: row.validFrom, childAction: null, childId: null } as const;
	if (row.part === "home_address") {
		return {
			...dated,
			part: "home_address",
			original: row.original ? homeAddressValue(row.original) : null,
			proposed: homeAddressValue(row.proposed),
		};
	}
	if (row.part === "health_insurance") {
		return {
			...dated,
			part: "health_insurance",
			original: row.original ? healthInsuranceValue(row.original) : null,
			proposed: healthInsuranceValue(row.proposed),
		};
	}
	return {
		...dated,
		part: "bank_account",
		original: row.original ? bankAccountValue(row.original) : null,
		proposed: bankAccountValue(row.proposed),
	};
}

function stored(row: Row): StoredChangeRequest {
	return {
		id: row.id,
		organizationId: row.organizationId,
		employeeId: row.employeeId,
		...valuesOf(row),
		status: row.status,
		reason: row.reason,
		approvalWorkflowId: row.approvalWorkflowId,
		submittedBy: row.submittedBy,
		createdAt: row.createdAt,
		decidedAt: row.decidedAt,
		decidedBy: row.decidedBy,
		decisionReason: row.decisionReason,
		selfApproved: row.selfApproved,
	};
}

type Scope = { organizationId: string; employeeId: string };

/** Whether a request to correct or remove this child is open: one per recorded child. */
export async function hasOpenChildRequest(
	client: Client,
	scope: { organizationId: string; childId: string },
): Promise<boolean> {
	const [open] = await client
		.select({ id: personalDetailsChangeRequest.id })
		.from(personalDetailsChangeRequest)
		.where(
			and(
				eq(personalDetailsChangeRequest.organizationId, scope.organizationId),
				eq(personalDetailsChangeRequest.childId, scope.childId),
				eq(personalDetailsChangeRequest.status, "open"),
			),
		)
		.limit(1);
	return open !== undefined;
}

export async function hasOpenChangeRequest(
	client: Client,
	scope: Scope & { part: DatedChangeRequestValues["part"] },
): Promise<boolean> {
	const [open] = await client
		.select({ id: personalDetailsChangeRequest.id })
		.from(personalDetailsChangeRequest)
		.where(
			and(
				eq(personalDetailsChangeRequest.organizationId, scope.organizationId),
				eq(personalDetailsChangeRequest.employeeId, scope.employeeId),
				eq(personalDetailsChangeRequest.part, scope.part),
				eq(personalDetailsChangeRequest.status, "open"),
			),
		)
		.limit(1);
	return open !== undefined;
}

/**
 * The employee's open requests in part order: one per dated part at most, and
 * any number of child requests (the partial unique indexes); only ids and
 * parts, never a value. `part` narrows it to one part.
 */
export async function openChangeRequestsOfEmployee(
	client: Pick<Database, "select">,
	scope: Scope & { part?: ChangeRequestValues["part"] },
): Promise<Array<{ requestId: string; part: ChangeRequestValues["part"] }>> {
	const rows = await client
		.select({ requestId: personalDetailsChangeRequest.id, part: personalDetailsChangeRequest.part })
		.from(personalDetailsChangeRequest)
		.where(
			and(
				eq(personalDetailsChangeRequest.organizationId, scope.organizationId),
				eq(personalDetailsChangeRequest.employeeId, scope.employeeId),
				eq(personalDetailsChangeRequest.status, "open"),
				scope.part ? eq(personalDetailsChangeRequest.part, scope.part) : undefined,
			),
		);
	return rows.toSorted(
		(left, right) =>
			PERSONAL_DETAILS_REQUEST_PARTS.indexOf(left.part) -
			PERSONAL_DETAILS_REQUEST_PARTS.indexOf(right.part),
	);
}

export async function insertChangeRequest(
	client: Client,
	input: Scope &
		ChangeRequestValues & {
			reason: string | null;
			submittedBy: string;
			at: Instant;
		},
): Promise<StoredChangeRequest> {
	const [row] = await client
		.insert(personalDetailsChangeRequest)
		.values({
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			part: input.part,
			original: input.original,
			proposed: input.proposed,
			validFrom: input.validFrom,
			childAction: input.childAction,
			childId: input.childId,
			reason: input.reason,
			submittedBy: input.submittedBy,
			createdAt: dateFromInstant(input.at),
		})
		.returning();
	return stored(row);
}

export async function linkChangeRequestWorkflow(
	client: Client,
	input: { organizationId: string; id: string; workflowId: string },
): Promise<number> {
	const updated = await client
		.update(personalDetailsChangeRequest)
		.set({ approvalWorkflowId: input.workflowId })
		.where(
			and(
				eq(personalDetailsChangeRequest.id, input.id),
				eq(personalDetailsChangeRequest.organizationId, input.organizationId),
			),
		)
		.returning({ id: personalDetailsChangeRequest.id });
	return updated.length;
}

export async function countLinkedChangeRequests(
	client: Client,
	input: { organizationId: string; id: string; workflowId: string },
): Promise<number> {
	const linked = await client
		.select({ id: personalDetailsChangeRequest.id })
		.from(personalDetailsChangeRequest)
		.where(
			and(
				eq(personalDetailsChangeRequest.id, input.id),
				eq(personalDetailsChangeRequest.organizationId, input.organizationId),
				eq(personalDetailsChangeRequest.approvalWorkflowId, input.workflowId),
			),
		);
	return linked.length;
}

/** The organization's request with this id; `lock` holds it until the transaction ends. */
export async function loadChangeRequest(
	client: Pick<Database, "select">,
	input: { organizationId: string; id: string; lock?: boolean },
): Promise<StoredChangeRequest | null> {
	const query = client
		.select()
		.from(personalDetailsChangeRequest)
		.where(
			and(
				eq(personalDetailsChangeRequest.id, input.id),
				eq(personalDetailsChangeRequest.organizationId, input.organizationId),
			),
		);
	const [row] = input.lock ? await query.for("update") : await query;
	return row ? stored(row) : null;
}

/** Settles an open request; false when it was no longer open. */
export async function settleChangeRequest(
	client: Client,
	input: {
		organizationId: string;
		id: string;
		status: Exclude<PersonalDetailsRequestStatus, "open">;
		at: Instant;
		decidedBy: string | null;
		decisionReason: string | null;
		selfApproved?: boolean;
	},
): Promise<boolean> {
	const updated = await client
		.update(personalDetailsChangeRequest)
		.set({
			status: input.status,
			decidedAt: dateFromInstant(input.at),
			decidedBy: input.decidedBy,
			decisionReason: input.decisionReason,
			selfApproved: input.selfApproved ?? false,
		})
		.where(
			and(
				eq(personalDetailsChangeRequest.id, input.id),
				eq(personalDetailsChangeRequest.organizationId, input.organizationId),
				eq(personalDetailsChangeRequest.status, "open"),
			),
		)
		.returning({ id: personalDetailsChangeRequest.id });
	return updated.length === 1;
}

/** Records on an approved addition the child its approval created. */
export async function recordAddedChild(
	client: Client,
	input: { organizationId: string; id: string; childId: string },
): Promise<void> {
	await client
		.update(personalDetailsChangeRequest)
		.set({ childId: input.childId })
		.where(
			and(
				eq(personalDetailsChangeRequest.id, input.id),
				eq(personalDetailsChangeRequest.organizationId, input.organizationId),
				eq(personalDetailsChangeRequest.childAction, "add"),
				eq(personalDetailsChangeRequest.status, "approved"),
			),
		);
}

/** The employee's requests, latest first; open ones are never cut off by the limit. */
export async function loadEmployeeChangeRequests(
	client: Pick<Database, "select">,
	scope: Scope & { limit: number },
): Promise<StoredChangeRequest[]> {
	const ofEmployee = and(
		eq(personalDetailsChangeRequest.organizationId, scope.organizationId),
		eq(personalDetailsChangeRequest.employeeId, scope.employeeId),
	);
	// One after another: `client` may be a transaction, which is one connection.
	const open = await client
		.select()
		.from(personalDetailsChangeRequest)
		.where(and(ofEmployee, eq(personalDetailsChangeRequest.status, "open")))
		.orderBy(desc(personalDetailsChangeRequest.createdAt));
	const recent = await client
		.select()
		.from(personalDetailsChangeRequest)
		.where(ofEmployee)
		.orderBy(desc(personalDetailsChangeRequest.createdAt), desc(personalDetailsChangeRequest.id))
		.limit(scope.limit);
	const rows = new Map([...open, ...recent].map((row) => [row.id, row]));
	return [...rows.values()]
		.map(stored)
		.toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
}

/** Every request of the employee, earliest first: for the personal data export (#2074). */
export async function loadEveryEmployeeChangeRequest(
	client: Pick<Database, "select">,
	scope: Scope,
): Promise<StoredChangeRequest[]> {
	const rows = await client
		.select()
		.from(personalDetailsChangeRequest)
		.where(
			and(
				eq(personalDetailsChangeRequest.organizationId, scope.organizationId),
				eq(personalDetailsChangeRequest.employeeId, scope.employeeId),
			),
		)
		.orderBy(asc(personalDetailsChangeRequest.createdAt), asc(personalDetailsChangeRequest.id));
	return rows.map(stored);
}
