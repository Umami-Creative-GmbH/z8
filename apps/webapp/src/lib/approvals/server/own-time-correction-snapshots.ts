import {
	parseRequesterCancellationMarker,
	REQUESTER_CANCELLED_REASON,
} from "@/lib/approvals/domain-adapters/time-correction-cancellation-marker";
import {
	normalizeTimeCorrectionOriginalWorkMetadata,
	normalizeTimeCorrectionWorkflowPayload,
} from "@/lib/approvals/domain-adapters/time-correction-contract";
import { LEGACY_OBSERVATION_SYSTEM_REASONS } from "@/lib/approvals/workflow/legacy-observation-planner";
import { instantFromDB } from "@/lib/datetime/drizzle-adapter";
import { compareInstants, instantFromDate, parseInstant } from "@/lib/datetime/temporal-core";
import type { TimeCorrectionOwnRequest } from "@/lib/self-service-requests/own-request";
import type {
	SelfServiceRequestAction,
	SelfServiceRequestStatus,
} from "@/lib/self-service-requests/types";

/*
 * How one stored time correction reads as the employee's own request (#2237, Approvals ADR 0006):
 * a legacy request's metadata and a canonical workflow's snapshots, validated fail-closed. A
 * snapshot that cannot be read is no request at all, never one shown with wrong data. Pure: the
 * reads that find the rows, and classify legacy requests, are in `own-time-corrections`.
 */

/** A legacy `approval_request` row of a time entry. */
export interface LegacyTimeCorrectionRow {
	id: string;
	entityId: string;
	organizationId: string;
	requestedBy: string;
	status: "pending" | "approved" | "rejected";
	createdAt: Date;
	approvedAt: Date | null;
	rejectionReason: string | null;
	/** The requester's own reason; classification reads it, the employee's list does not. */
	reason: string | null;
	metadata: unknown;
}

/** A canonical `approval_workflow` row. */
export interface CanonicalTimeCorrectionRow {
	id: string;
	organizationId: string;
	workflowType: string;
	sourceType: string;
	sourceId: string;
	requesterEmployeeId: string | null;
	status: string;
	contextSnapshot: unknown;
	displaySnapshot: unknown;
	submittedAt: Date;
	completedAt: Date | null;
	cancelledAt: Date | null;
	decisionReason: string | null;
}

/** What a legacy correction request's metadata says: the workflow it mirrors, and any cancellation. */
export interface LegacyTimeCorrectionMetadata {
	workflowId: string | null;
	/** `invalid`: a cancellation marker that cannot be trusted, read as a final rejection. */
	cancellationState: "absent" | "requester" | "invalid";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HREF = "/time-tracking";

/** A legacy request's metadata, or null when it is malformed. */
export function readLegacyTimeCorrectionMetadata(
	row: LegacyTimeCorrectionRow,
): LegacyTimeCorrectionMetadata | null {
	try {
		return parseLegacyTimeCorrectionMetadata(row);
	} catch {
		return null;
	}
}

/** A legacy request, classified as a time correction, with its readable metadata. */
export function ownTimeCorrectionFromRequest(
	row: LegacyTimeCorrectionRow,
	metadata: LegacyTimeCorrectionMetadata,
): TimeCorrectionOwnRequest {
	const status: SelfServiceRequestStatus =
		metadata.cancellationState === "requester"
			? "cancelled"
			: metadata.cancellationState === "invalid"
				? "rejected"
				: row.status;
	return {
		sourceType: "time_correction",
		id: row.id,
		status,
		submittedAt: instantFromDate(row.createdAt).toString(),
		resolvedAt: row.approvedAt ? instantFromDate(row.approvedAt).toString() : null,
		decisionReason: row.rejectionReason,
		actions: metadata.cancellationState === "invalid" ? ["view"] : actionsFor(status),
		href: HREF,
		facts: { workPeriodId: row.entityId },
	};
}

/**
 * A canonical workflow as the employee's own time correction, or null when it is not one of
 * theirs in this organization or its snapshots cannot be read.
 */
export function ownTimeCorrectionFromWorkflow(
	row: CanonicalTimeCorrectionRow,
	scope: { organizationId: string; employeeId: string },
): TimeCorrectionOwnRequest | null {
	if (
		row.organizationId !== scope.organizationId ||
		row.requesterEmployeeId !== scope.employeeId ||
		row.workflowType !== "time_correction" ||
		row.sourceType !== "time_entry" ||
		(row.status !== "pending" &&
			row.status !== "approved" &&
			row.status !== "rejected" &&
			row.status !== "cancelled")
	) {
		return null;
	}

	try {
		const context = row.contextSnapshot;
		if (
			!isPlainRecord(context) ||
			(Object.hasOwn(context, "organizationId") && context.organizationId !== row.organizationId) ||
			(Object.hasOwn(context, "requesterEmployeeId") &&
				context.requesterEmployeeId !== row.requesterEmployeeId) ||
			(Object.hasOwn(context, "workflowType") && context.workflowType !== row.workflowType) ||
			(Object.hasOwn(context, "source") &&
				(!isPlainRecord(context.source) ||
					context.source.id !== row.sourceId ||
					context.source.type !== row.sourceType))
		) {
			throw new Error();
		}
		const correction = parseCanonicalTimeCorrectionContext(row.contextSnapshot);
		assertCanonicalTimeCorrectionDisplay(
			row.displaySnapshot,
			correction,
			row.requesterEmployeeId,
			context.timeCorrectionOriginalWorkMetadata,
		);
		const status: SelfServiceRequestStatus = row.status;
		const resolvedAt = status === "cancelled" ? row.cancelledAt : row.completedAt;
		return {
			sourceType: "time_correction",
			id: row.id,
			status,
			submittedAt: instantFromDate(row.submittedAt).toString(),
			resolvedAt: resolvedAt ? instantFromDate(resolvedAt).toString() : null,
			decisionReason: employeeFacingWorkflowReason(status, row.decisionReason),
			actions: actionsFor(status),
			href: HREF,
			facts: { workPeriodId: row.sourceId },
		};
	} catch {
		return null;
	}
}

/** A rejection asks for a fix; a pending correction may be cancelled. */
function actionsFor(status: SelfServiceRequestStatus): SelfServiceRequestAction[] {
	if (status === "rejected") return ["fix", "view"];
	if (status === "pending") return ["cancel", "view"];
	return ["view"];
}

/**
 * A canonical workflow's reason as the employee reads it: the reasons the system wrote itself (the
 * legacy mirror's rejection or cancellation fallbacks, and the marker the requester's own
 * cancellation writes on the cancelled workflow), not a person's words, are none. The marker is
 * hidden only on a cancelled workflow: a rejection whose text is exactly `requester_cancelled`
 * stays visible.
 */
function employeeFacingWorkflowReason(
	status: SelfServiceRequestStatus,
	reason: string | null,
): string | null {
	if (reason === null || LEGACY_OBSERVATION_SYSTEM_REASONS.has(reason)) return null;
	return status === "cancelled" && reason === REQUESTER_CANCELLED_REASON ? null : reason;
}

function parseLegacyTimeCorrectionMetadata(
	row: LegacyTimeCorrectionRow,
): LegacyTimeCorrectionMetadata {
	const value = row.metadata;
	if (!isPlainRecord(value)) throw new Error();
	const correction = Object.getOwnPropertyDescriptor(value, "timeCorrection");
	if (!correction?.enumerable || !("value" in correction)) throw new Error();
	normalizeTimeCorrectionWorkflowPayload({ timeCorrection: correction.value });

	const workflow = Object.getOwnPropertyDescriptor(value, "workflow");
	let workflowId: string | null = null;
	if (workflow) {
		if (!workflow.enumerable || !("value" in workflow) || !isPlainRecord(workflow.value)) {
			throw new Error();
		}
		if (
			Object.keys(workflow.value).length !== 2 ||
			typeof workflow.value.id !== "string" ||
			workflow.value.organizationId !== row.organizationId
		) {
			throw new Error();
		}
		workflowId = workflow.value.id;
	}

	const marker = Object.getOwnPropertyDescriptor(value, "cancellation");
	if (!marker) return { workflowId, cancellationState: "absent" };
	try {
		if (
			!marker.enumerable ||
			!("value" in marker) ||
			row.status !== "rejected" ||
			row.rejectionReason !== null ||
			!(row.approvedAt instanceof Date)
		) {
			throw new Error();
		}
		const cancellation = parseRequesterCancellationMarker(marker.value);
		if (
			cancellation.organizationId !== row.organizationId ||
			cancellation.requesterEmployeeId !== row.requestedBy ||
			cancellation.workPeriodId !== row.entityId
		) {
			throw new Error();
		}
		parseCanonicalTimeCorrectionContext(value);
		const submission = strictOwnDataRecord(
			Object.getOwnPropertyDescriptor(value, "submission")?.value,
			Object.hasOwn(
				Object.getOwnPropertyDescriptor(value, "submission")?.value ?? {},
				"submissionId",
			)
				? ["key", "submissionId", "resultKind", "originalStatus"]
				: ["key", "resultKind", "originalStatus"],
		);
		if (
			(cancellation.chainInstanceId === null && submission.resultKind !== "default_created") ||
			(cancellation.chainInstanceId !== null && submission.resultKind !== "chain_created")
		) {
			throw new Error();
		}
		const approvedAt = instantFromDB(row.approvedAt);
		if (!approvedAt || compareInstants(parseInstant(cancellation.cancelledAt), approvedAt) !== 0) {
			throw new Error();
		}
		return { workflowId, cancellationState: "requester" };
	} catch {
		return { workflowId, cancellationState: "invalid" };
	}
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
	);
}

function parseCanonicalTimeCorrectionContext(value: unknown) {
	if (!isPlainRecord(value) || !isPlainRecord(value.submission)) throw new Error();
	const correction = normalizeTimeCorrectionWorkflowPayload({
		timeCorrection: value.timeCorrection,
	}).timeCorrection;
	const submission = value.submission;
	const keys = Object.keys(submission);
	const hasSubmissionId = Object.hasOwn(submission, "submissionId");
	if (
		keys.length !== (hasSubmissionId ? 4 : 3) ||
		!keys.every((key) => ["key", "submissionId", "resultKind", "originalStatus"].includes(key)) ||
		typeof submission.key !== "string" ||
		submission.key.length === 0 ||
		(hasSubmissionId &&
			(typeof submission.submissionId !== "string" || !UUID.test(submission.submissionId))) ||
		(submission.resultKind !== "default_created" &&
			submission.resultKind !== "chain_created" &&
			submission.resultKind !== "auto_completed") ||
		(submission.originalStatus !== "pending" && submission.originalStatus !== "approved") ||
		(submission.resultKind === "auto_completed") !== (submission.originalStatus === "approved")
	) {
		throw new Error();
	}
	return correction;
}

/** Throws unless the display snapshot is exactly the projection of this correction. */
function assertCanonicalTimeCorrectionDisplay(
	value: unknown,
	correction: ReturnType<typeof normalizeTimeCorrectionWorkflowPayload>["timeCorrection"],
	requesterEmployeeId: string,
	originalWorkMetadata: unknown,
): void {
	const envelope = strictOwnDataRecord(value, ["displayPayload", "searchText"]);
	if (!isPlainRecord(envelope.displayPayload)) throw new Error();
	const namedProjection =
		Object.hasOwn(envelope.displayPayload, "requesterEmployeeId") ||
		Object.hasOwn(envelope.displayPayload, "requesterName");
	const hasWorkMetadata = Object.hasOwn(correction, "workLocationType");
	// Observed legacy workflows use the adapter's named projection; production
	// canonical submissions use the submission owner's endpoint/work projection.
	const payload = strictOwnDataRecord(
		envelope.displayPayload,
		namedProjection
			? ["requesterEmployeeId", "requesterName", "title", "action", "endpoints"]
			: ["title", "action", "endpoints", ...(hasWorkMetadata ? ["workMetadata"] : [])],
	);
	if (namedProjection) {
		if (
			payload.requesterEmployeeId !== requesterEmployeeId ||
			safeDisplayString(payload.requesterName, 200, false).length === 0
		) {
			throw new Error();
		}
	} else if ("workLocationType" in correction) {
		const work = strictOwnDataRecord(payload.workMetadata, ["original", "requested"]);
		const original = normalizeTimeCorrectionOriginalWorkMetadata(
			strictOwnDataRecord(work.original, ["workLocationType", "workCategoryId"]),
		);
		const requested = normalizeTimeCorrectionOriginalWorkMetadata(
			strictOwnDataRecord(work.requested, ["workLocationType", "workCategoryId"]),
		);
		const recorded = normalizeTimeCorrectionOriginalWorkMetadata(originalWorkMetadata);
		if (
			original.workLocationType !== recorded.workLocationType ||
			original.workCategoryId !== recorded.workCategoryId ||
			requested.workLocationType !== correction.workLocationType ||
			requested.workCategoryId !== correction.workCategoryId
		) {
			throw new Error();
		}
	}
	const title = safeDisplayString(payload.title, 100, false);
	safeDisplayString(envelope.searchText, 1000, true);
	const expectedEndpoints = [
		...(correction.clockInCorrectionId ? ["Clock in"] : []),
		...(correction.clockOutCorrectionId ? ["Clock out"] : []),
	];
	if (
		title !== "Time correction" ||
		payload.action !== correction.action ||
		!strictStringArrayEquals(payload.endpoints, expectedEndpoints)
	) {
		throw new Error();
	}
}

function strictOwnDataRecord(
	value: unknown,
	expectedKeys: readonly string[],
): Record<string, unknown> {
	if (!isPlainRecord(value)) throw new Error();
	const keys = Reflect.ownKeys(value);
	const expectedKeySet = new Set(expectedKeys);
	if (
		keys.length !== expectedKeys.length ||
		keys.some((key) => typeof key !== "string" || !expectedKeySet.has(key))
	) {
		throw new Error();
	}
	const result: Record<string, unknown> = {};
	for (const key of expectedKeys) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error();
		result[key] = descriptor.value;
	}
	return result;
}

function safeDisplayString(value: unknown, maxLength: number, allowEmpty: boolean): string {
	if (
		typeof value !== "string" ||
		value.length > maxLength ||
		(!allowEmpty && value.trim().length === 0) ||
		[...value].some((character) => {
			const code = character.charCodeAt(0);
			return code <= 31 || code === 127;
		})
	) {
		throw new Error();
	}
	return value;
}

function strictStringArrayEquals(value: unknown, expected: readonly string[]): boolean {
	if (
		!Array.isArray(value) ||
		Object.getPrototypeOf(value) !== Array.prototype ||
		value.length !== expected.length
	) {
		return false;
	}
	const ownKeys = Reflect.ownKeys(value);
	const expectedKeys = [...expected.map((_, index) => String(index)), "length"];
	const expectedKeySet = new Set(expectedKeys);
	if (
		ownKeys.length !== expectedKeys.length ||
		ownKeys.some((key) => typeof key !== "string" || !expectedKeySet.has(key))
	) {
		return false;
	}
	return expected.every((item, index) => {
		const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
		return descriptor?.enumerable && "value" in descriptor && descriptor.value === item;
	});
}
