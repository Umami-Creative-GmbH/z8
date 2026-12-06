/**
 * Write policies of the documenting command: what surrounds judging and recording one finding. A
 * policy first establishes that the target belongs to the organization, then hands the engine the
 * context every later read and the write go through: the handle, the timezone, its own "now" and
 * the resolved target. On-call (a locked shift) and maternity (the record-write transaction, the
 * audit entry) bring their own; every other monitor uses the ordinary one.
 */
import type { Instant } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type { StatutoryAcknowledgementRecord } from "../acknowledgements";
import { loadEmployeeInOrganization } from "../employee-scope";
import type { StatutoryReviewReadContext } from "../review-projection";

/** Reads, and the one insert of the acknowledgement. */
export type DocumentationWriter = Pick<DatabaseClient, "select" | "query" | "insert">;

/** Who documents, in which organization, as the request reached the server. */
export interface DocumentationScope {
	readonly organizationId: string;
	readonly actorUserId: string;
	readonly now: Instant;
}

/** What judging and recording run on, inside the write policy. */
export interface DocumentationContext<Resolved> extends StatutoryReviewReadContext {
	readonly db: DocumentationWriter;
	readonly actorUserId: string;
	/** The target as the policy resolved it inside the organization (on-call: the locked call). */
	readonly target: Resolved;
}

export interface DocumentationWritePolicy<
	Db,
	Target,
	Resolved,
	Ctx extends DocumentationContext<Resolved> = DocumentationContext<Resolved>,
> {
	/**
	 * Establishes that `target` belongs to the organization (a `NotFoundError` otherwise, before
	 * anything is judged), then runs `body` with the context. Every database read of documenting a
	 * finding happens inside it.
	 */
	run<T>(
		db: Db,
		scope: DocumentationScope,
		target: Target,
		body: (ctx: Ctx) => Promise<T>,
	): Promise<T>;
	/** After the acknowledgement is recorded, inside `run`; `created` is false for a retry. */
	afterRecord?(ctx: Ctx, record: StatutoryAcknowledgementRecord, created: boolean): Promise<void>;
}

/** A target naming the employee the finding is about. */
export interface EmployeeTarget {
	readonly employeeId: string;
}

/** Reads `load` once, on first use. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
	let loaded: Promise<T> | undefined;
	return () => {
		loaded ??= load();
		return loaded;
	};
}

/**
 * The ordinary policy: the plain handle, no lock. The employee is loaded within the organization;
 * the timezone is read on first use; "now" is the request's.
 */
export function ordinaryWritePolicy<Target extends EmployeeTarget>(): DocumentationWritePolicy<
	DocumentationWriter,
	Target,
	Target
> {
	return {
		async run(db, scope, target, body) {
			await loadEmployeeInOrganization(db, {
				organizationId: scope.organizationId,
				employeeId: target.employeeId,
			});
			return body({
				db,
				organizationId: scope.organizationId,
				actorUserId: scope.actorUserId,
				now: scope.now,
				timezone: once(() => loadOrganizationTimezone(db, scope.organizationId)),
				target,
			});
		},
	};
}
