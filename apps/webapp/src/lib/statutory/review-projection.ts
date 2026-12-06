/**
 * The review projection (see CONTEXT.md): how a monitor judges one subject for org-admin review,
 * and whether that finding is acknowledgeable now. Types only. Documenting a finding judges by it
 * (`documenting/define-documentation.ts`); the review inbox is meant to list findings by the same
 * object, so what the inbox offers to acknowledge is what an admin can document. Each monitor
 * defines one beside its Scheduling projection.
 */
import type { Instant } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { DocumentationRefusalCode } from "./documenting/refusals";
import type { StatutoryFinding } from "./finding";
import type { StatutoryReviewDomain } from "./review-domains";

/** A read-only handle: judging never writes. */
export type StatutoryReviewReader = Pick<DatabaseClient, "select" | "query">;

export interface StatutoryReviewReadContext {
	readonly db: StatutoryReviewReader;
	readonly organizationId: string;
	/** The organization's calendar timezone, read once on first use. */
	readonly timezone: () => Promise<string>;
	readonly now: Instant;
}

/**
 * Whether a judged finding can be acknowledged now. A refusal names when a write applies it:
 * `before_fingerprint` wins over a changed input fingerprint (a Minijob month that cannot count as
 * unforeseeable), `after_fingerprint` applies only to the figures the admin was shown (a maternity
 * week without a substitute day).
 */
export type Acknowledgeability =
	| { readonly status: "acknowledgeable" }
	| {
			readonly status: "not_acknowledgeable";
			readonly refusal: DocumentationRefusalCode;
			readonly message: string;
			readonly field?: string;
			readonly appliesOnWrite: "before_fingerprint" | "after_fingerprint";
	  };

export interface StatutoryReviewProjection<
	Target,
	Evaluation extends { readonly finding: StatutoryFinding },
> {
	readonly reviewDomain: StatutoryReviewDomain;
	/** Re-judges one subject under the monitor's own window rules; null = no such finding now. */
	rejudge(ctx: StatutoryReviewReadContext, target: Target): Promise<Evaluation | null>;
	/**
	 * Pure; also works on a bulk-judged evaluation. Default: acknowledgeable iff the finding has an
	 * acknowledgement subject (`acknowledgeabilityOf` applies it).
	 */
	acknowledgeable?(evaluation: Evaluation): Acknowledgeability;
}
