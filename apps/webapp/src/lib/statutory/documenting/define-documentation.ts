/**
 * The documenting command (#2204; "Documenting a finding" in CONTEXT.md): the one way an org admin
 * records a statutory acknowledgement. A monitor binds its adapter with `defineDocumentation`:
 *
 *   export const acknowledgeX = defineDocumentation({
 *     acknowledgementKind: "x_review",
 *     projection: xReviewProjection,       // re-judges one subject; acknowledgeable now?
 *     checkRequest: (target) => …,         // optional, pure: refuse a malformed request
 *     prepare: (ctx, evaluation, evidence) => ({ reason, legalNote, metadata, revision }),
 *     write: onCallWritePolicy,            // optional: default `ordinaryWritePolicy()`
 *   });
 *
 * The engine owns the order of the checks; an adapter never repeats them:
 *
 * 1. `checkRequest`: pure, no database access. Then free-text evidence (evidence carrying a
 *    `reason`): a blank reason → `statutory_reason_required`, also pure. Fixed-reason evidence
 *    (maternity's confirmed conditions) carries none and is left to `checkRequest`.
 * 2. The write policy: the target's organization first (a `NotFoundError` before anything is
 *    judged), then every read.
 * 3. Re-judge with the projection: no evaluation, no acknowledgement subject, or a subject of
 *    another acknowledgement kind → `statutory_finding_not_found`.
 * 4. Not acknowledgeable, applied before the fingerprint.
 * 5. Fingerprint mismatch → `statutory_finding_changed`.
 * 6. Not acknowledgeable, applied after the fingerprint.
 * 7. `prepare`: evidence-dependent preconditions and the record's details.
 * 8. Record the server's subject and input fingerprint, never the request's.
 * 9. The policy's `afterRecord`, told whether a row was created.
 *
 * The caller authorizes (`organizationAction` with `requires: "orgAdmin"`).
 */
import { dateFromInstant, type Instant } from "@/lib/datetime/temporal-core";
import type { StatutoryAcknowledgementKind } from "../acknowledgement-kinds";
import {
	insertStatutoryAcknowledgement,
	type StatutoryAcknowledgementRecord,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import type { StatutoryFinding } from "../finding";
import type { Acknowledgeability, StatutoryReviewProjection } from "../review-projection";
import { findingChanged, findingNotFound, reasonRequired, refuseDocumentation } from "./refusals";
import {
	type DocumentationContext,
	type DocumentationScope,
	type DocumentationWritePolicy,
	type DocumentationWriter,
	type EmployeeTarget,
	ordinaryWritePolicy,
} from "./write-policy";

/** What an evaluation carries at least: the finding as judged now. */
export interface JudgedFinding {
	readonly finding: StatutoryFinding;
}

/** The admin's reason and optional legal note: the evidence of every free-text monitor. */
export interface FreeTextEvidence {
	readonly reason: string;
	readonly legalNote?: string | null;
}

/** What `prepare` hands to storage besides the judged subject and fingerprint. */
export interface PreparedDocumentation {
	readonly reason: string;
	readonly legalNote?: string | null;
	/** Admin-only context worth keeping, e.g. the figures documented. */
	readonly metadata?: Record<string, unknown>;
	/** Distinguishes documenting other figures under the same fingerprint (a shown total). */
	readonly revision?: string;
	/** Default: when the row is inserted. */
	readonly acknowledgedAt?: Instant;
}

export interface DocumentationRequest<Target, Evidence> {
	readonly organizationId: string;
	readonly actorUserId: string;
	readonly now: Instant;
	/** What the request names; the projection decides the subject. */
	readonly target: Target;
	/** The finding's input fingerprint as the admin was shown it. */
	readonly expectedFingerprint: string;
	readonly evidence: Evidence;
}

export type DocumentingCommand<Db, Target, Evidence> = (
	db: Db,
	request: DocumentationRequest<Target, Evidence>,
) => Promise<StatutoryAcknowledgementRecord>;

type Prepare<Ctx, Evaluation, Evidence> = (
	ctx: Ctx,
	evaluation: Evaluation,
	evidence: Evidence,
) => PreparedDocumentation | Promise<PreparedDocumentation>;

interface DocumentationSpecBase<Target, Resolved, Evaluation extends JudgedFinding, Evidence> {
	readonly acknowledgementKind: StatutoryAcknowledgementKind;
	readonly projection: StatutoryReviewProjection<Resolved, Evaluation>;
	/** Pure, no database access: refuses a malformed request (`statutory_invalid_subject`…). */
	readonly checkRequest?: (target: Target, evidence: Evidence) => void;
	/** The `field` the shared "not found" and "changed" refusals name, as the form knows them. */
	readonly fields?: { readonly findingNotFound?: string; readonly findingChanged?: string };
}

/** The ordinary write policy; `prepare` may be left out for free-text evidence. */
type OrdinarySpec<Target, Evaluation extends JudgedFinding, Evidence> = DocumentationSpecBase<
	Target,
	Target,
	Evaluation,
	Evidence
> & { readonly write?: undefined };

/** A monitor's own write policy (on-call, maternity). */
type PolicySpec<
	Db,
	Target,
	Resolved,
	Evaluation extends JudgedFinding,
	Evidence,
	Ctx extends DocumentationContext<Resolved>,
> = DocumentationSpecBase<Target, Resolved, Evaluation, Evidence> & {
	readonly write: DocumentationWritePolicy<Db, Target, Resolved, Ctx>;
};

export function defineDocumentation<
	Target extends EmployeeTarget,
	Evaluation extends JudgedFinding,
	Evidence extends FreeTextEvidence = FreeTextEvidence,
>(
	spec: OrdinarySpec<Target, Evaluation, Evidence> & {
		readonly prepare?: Prepare<DocumentationContext<Target>, Evaluation, Evidence>;
	},
): DocumentingCommand<DocumentationWriter, Target, Evidence>;
export function defineDocumentation<
	Target extends EmployeeTarget,
	Evaluation extends JudgedFinding,
	Evidence,
>(
	spec: OrdinarySpec<Target, Evaluation, Evidence> & {
		readonly prepare: Prepare<DocumentationContext<Target>, Evaluation, Evidence>;
	},
): DocumentingCommand<DocumentationWriter, Target, Evidence>;
export function defineDocumentation<
	Db,
	Target,
	Resolved,
	Evaluation extends JudgedFinding,
	Evidence extends FreeTextEvidence = FreeTextEvidence,
	Ctx extends DocumentationContext<Resolved> = DocumentationContext<Resolved>,
>(
	spec: PolicySpec<Db, Target, Resolved, Evaluation, Evidence, Ctx> & {
		readonly prepare?: Prepare<Ctx, Evaluation, Evidence>;
	},
): DocumentingCommand<Db, Target, Evidence>;
export function defineDocumentation<
	Db,
	Target,
	Resolved,
	Evaluation extends JudgedFinding,
	Evidence,
	Ctx extends DocumentationContext<Resolved> = DocumentationContext<Resolved>,
>(
	spec: PolicySpec<Db, Target, Resolved, Evaluation, Evidence, Ctx> & {
		readonly prepare: Prepare<Ctx, Evaluation, Evidence>;
	},
): DocumentingCommand<Db, Target, Evidence>;
export function defineDocumentation(
	spec: DocumentationSpecBase<unknown, unknown, JudgedFinding, unknown> & {
		readonly write?: DocumentationWritePolicy<unknown, unknown, unknown>;
		readonly prepare?: Prepare<DocumentationContext<unknown>, JudgedFinding, unknown>;
	},
): DocumentingCommand<unknown, unknown, unknown> {
	const policy =
		spec.write ??
		(ordinaryWritePolicy<EmployeeTarget>() as DocumentationWritePolicy<unknown, unknown, unknown>);
	const prepare = spec.prepare ?? freeTextPreparation;
	return async (db, request) => {
		spec.checkRequest?.(request.target, request.evidence);
		checkFreeTextEvidence(request.evidence);
		const scope: DocumentationScope = {
			organizationId: request.organizationId,
			actorUserId: request.actorUserId,
			now: request.now,
		};
		return policy.run(db, scope, request.target, async (ctx) => {
			const evaluation = await spec.projection.rejudge(ctx, ctx.target);
			const subject = evaluation ? statutoryAcknowledgementSubjectOf(evaluation.finding) : null;
			if (!evaluation || !subject || subject.kind !== spec.acknowledgementKind) {
				throw findingNotFound(spec.fields?.findingNotFound);
			}
			const acknowledgeability = acknowledgeabilityOf(spec.projection, evaluation);
			const notAcknowledgeable =
				acknowledgeability.status === "not_acknowledgeable" ? acknowledgeability : null;
			if (notAcknowledgeable?.appliesOnWrite === "before_fingerprint") {
				throw refusalOf(notAcknowledgeable);
			}
			if (evaluation.finding.inputFingerprint !== request.expectedFingerprint) {
				throw findingChanged(spec.fields?.findingChanged);
			}
			if (notAcknowledgeable) {
				throw refusalOf(notAcknowledgeable);
			}
			const prepared = await prepare(ctx, evaluation, request.evidence);
			const { record, created } = await insertStatutoryAcknowledgement(ctx.db, {
				...subject,
				organizationId: ctx.organizationId,
				actorUserId: ctx.actorUserId,
				inputFingerprint: evaluation.finding.inputFingerprint,
				reason: prepared.reason,
				legalNote: prepared.legalNote ?? null,
				metadata: prepared.metadata,
				revision: prepared.revision,
				acknowledgedAt: prepared.acknowledgedAt && dateFromInstant(prepared.acknowledgedAt),
			});
			await policy.afterRecord?.(ctx, record, created);
			return record;
		});
	};
}

/**
 * Whether `evaluation` is acknowledgeable now: never without an acknowledgement subject, else by
 * the projection's own rule (default: acknowledgeable).
 */
export function acknowledgeabilityOf<Evaluation extends JudgedFinding>(
	projection: Pick<StatutoryReviewProjection<never, Evaluation>, "acknowledgeable">,
	evaluation: Evaluation,
): Acknowledgeability {
	if (!statutoryAcknowledgementSubjectOf(evaluation.finding)) {
		return {
			status: "not_acknowledgeable",
			refusal: "statutory_finding_not_found",
			message: "This finding cannot be acknowledged",
			appliesOnWrite: "before_fingerprint",
		};
	}
	return projection.acknowledgeable?.(evaluation) ?? { status: "acknowledgeable" };
}

function refusalOf(
	acknowledgeability: Extract<Acknowledgeability, { status: "not_acknowledgeable" }>,
) {
	return refuseDocumentation(
		acknowledgeability.refusal,
		acknowledgeability.message,
		acknowledgeability.field,
	);
}

/** Refuses free-text evidence with a blank reason; any other evidence passes. Pure. */
function checkFreeTextEvidence(evidence: unknown): void {
	if (
		typeof evidence === "object" &&
		evidence !== null &&
		"reason" in evidence &&
		typeof evidence.reason === "string" &&
		!evidence.reason.trim()
	) {
		throw reasonRequired();
	}
}

/** Free-text evidence as recorded, with the admin-only `metadata` worth keeping beside it. */
export function documentFreeText(
	{ reason, legalNote }: FreeTextEvidence,
	metadata?: Record<string, unknown>,
): PreparedDocumentation {
	return { reason, legalNote: legalNote ?? null, metadata };
}

function freeTextPreparation(
	_ctx: unknown,
	_evaluation: unknown,
	evidence: unknown,
): PreparedDocumentation {
	return documentFreeText(evidence as FreeTextEvidence);
}
