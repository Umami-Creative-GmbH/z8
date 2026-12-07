import { and, eq } from "drizzle-orm";
import { Exit } from "effect";
import { db } from "@/db";
import { approvalRequest } from "@/db/schema";
import type { AbsenceDeputyView } from "@/lib/absences/deputy";
import type {
	ApprovalDetail,
	ApprovalQueryParams,
	ApprovalTypeHandler,
	UnifiedApprovalItem,
} from "@/lib/approvals/domain/types";
import { dateFromInstant, type Instant, instantFromDate } from "@/lib/datetime/temporal-core";
import { getInstantLocalMinuteFields } from "@/lib/datetime/temporal-format";
import { runtime } from "@/lib/effect/runtime";
import { isDeputyDecisionEntityType } from "../deputy/deputy-decision";
import {
	type DeputyDecisionView,
	loadDeputyDecidedEarlierStages,
	loadDeputyDecisionsForEntities,
} from "../deputy/deputy-decision-store";
import { buildAbsenceDeputySection } from "../presentation/absence-deputy";
import {
	buildAbsenceReviewSections,
	prepareAbsenceReviewEvidence,
} from "../presentation/absence-review";
import {
	buildAbsenceWorkBalanceSections,
	prepareAbsenceWorkBalance,
} from "../presentation/absence-work-balance";
import { buildTimeReviewSections, prepareTimeReviewEvidence } from "../presentation/time-review";
import {
	buildTravelExpenseReportReviewSections,
	prepareTravelExpenseReportReviewEvidence,
} from "../presentation/travel-expense-report-review";
import {
	buildTravelExpenseReviewSections,
	prepareTravelExpenseReviewEvidence,
} from "../presentation/travel-expense-review";
import { vehicleUseWarningReviewText } from "../presentation/vehicle-use-warning-text";
import type { TimeCorrectionMetadataChanges } from "../server/time-correction-review-metadata";
import { isTimeApprovalWorkflowType } from "../time-approval-kinds";
import {
	type ApprovalTriagePolicy,
	DEFAULT_APPROVAL_TRIAGE_POLICY,
	getEffectiveApprovalTriagePolicy,
} from "../triage-policy";
import type { ApprovalWorkflowType } from "../workflow/types";
import type {
	CanonicalInboxApproval,
	CanonicalInboxApprovalBatch,
	CanonicalInboxCountInput,
	CanonicalInboxLoadInput,
	CanonicalInboxRead,
	CanonicalInboxReadDatabase,
} from "./canonical-inbox-read";
import { CANONICAL_INBOX_READS, ordinaryWorkPeriodInboxRead } from "./canonical-inbox-reads";
import {
	type ComplianceExceptionInboxRead,
	type ComplianceExceptionInboxScope,
	complianceExceptionInboxRead,
	loadComplianceExceptionInboxDetail,
} from "./compliance-exception-inbox";
import {
	coversByApprover,
	markCoveringFor,
	markDecidedEarlierStage,
	viewerHasOwnRight,
} from "./covering-marks";
import { ApprovalInboxBadRequestError } from "./current-actor";
import type {
	countOrdinaryCanonicalApprovals,
	loadOrdinaryCanonicalApprovals,
	OrdinaryCanonicalApproval,
	OrdinaryCanonicalListFilters,
} from "./ordinary-canonical-read";
import { markOwnRequest } from "./own-request";
import { getAgeDays, serializeDate } from "./serialization";
import {
	type ApprovalInboxSource,
	getSupportedInboxHandler,
	getSupportedInboxSources,
	isSupportedInboxType,
} from "./source-adapters";
import { isGraverSourceFailure } from "./source-failure";
import {
	type ApprovalInboxTriageEvidenceLoader,
	loadCurrentApprovalTriageEvidence,
	resolveApprovalInboxTriage,
	unknownApprovalInboxTriageEvidence,
} from "./triage-evidence";

import type {
	ApprovalInboxCover,
	ApprovalInboxCoveringSection,
	ApprovalInboxDetailResult,
	ApprovalInboxDetailSection,
	ApprovalInboxItem,
	ApprovalInboxListResult,
	ApprovalInboxLocalizedText,
	ApprovalInboxRiskLevel,
	ApprovalInboxSourceFailure,
	ApprovalInboxStatus,
	ApprovalInboxTimeComparison,
	ApprovalInboxType,
	ApprovalInboxWarning,
} from "./types";

export interface ApprovalInboxListParams extends ApprovalQueryParams {
	types?: ApprovalInboxType[];
	/** Absent approvers the viewer covers for right now, with their names (#1016). */
	covering?: ApprovalInboxCover[];
	/**
	 * The compliance exceptions the viewer sees (#1977, ADR-0005); without one, none are
	 * listed or counted. Resolve it with `resolveComplianceExceptionInboxScope`.
	 */
	complianceExceptionScope?: ComplianceExceptionInboxScope | null;
	/**
	 * The viewer opens the inbox only by managing Compliance, without approver access (#1977):
	 * no approval source, canonical read or "Covering for" section, only compliance exceptions.
	 */
	complianceExceptionsOnly?: boolean;
	/**
	 * The viewer opens the inbox without approver access, by a right the kind's own read judges
	 * (#2072, `decidesByCurrentRight`, personal details change requests): only those reads list
	 * and count, never an approval source, another canonical read or a "Covering for" section.
	 * Compliance exceptions still follow `complianceExceptionScope`.
	 */
	currentRightKindsOnly?: boolean;
}

/** The canonical reads a viewer without approver access still reads (#2072). */
function currentRightReads<Read extends { decidesByCurrentRight?: boolean }>(
	reads: readonly Read[],
): Read[] {
	return reads.filter((read) => read.decidesByCurrentRight === true);
}

interface GetApprovalInboxListFromSourcesInput {
	/** The compliance exception adapter (#1977); none unless given. */
	complianceExceptionRead?: ComplianceExceptionInboxRead;
	triagePolicy?: ApprovalTriagePolicy;
	loadTriageEvidence?: ApprovalInboxTriageEvidenceLoader;
	/**
	 * Every row of each "Covering for" section, in order, instead of its first
	 * `COVERING_SECTION_LIMIT` (#1978): for a caller that reads evidence itself and must cut
	 * each section after it, as the inbox does. A section's `hasMore` and `count` are unchanged.
	 */
	uncutCoveringSections?: boolean;
	/**
	 * The counts, total and count warnings alone (#1980): no row is listed, so no triage
	 * evidence is read and no "Covering for" section is built. For a caller that shows only
	 * the pending total.
	 */
	countsOnly?: boolean;
	sources: ApprovalInboxSource[];
	params: ApprovalInboxListParams;
	now?: Date;
	/** The canonical kinds' inbox reads (#1058); none unless given. */
	canonicalReads?: readonly CanonicalInboxRead[];
	/** Stands in for the ordinary work-period read's list. */
	loadCanonicalOrdinaryApprovals?: (
		input: Parameters<typeof loadOrdinaryCanonicalApprovals>[0],
	) => Promise<OrdinaryCanonicalApproval[]>;
	/** Stands in for the ordinary work-period read's count. */
	countCanonicalOrdinaryApprovals?: (
		input: Parameters<typeof countOrdinaryCanonicalApprovals>[0],
	) => Promise<number>;
	/** Of the covered items' requests, those whose earlier stage the deputy decided (#1016). */
	loadDeputyDecidedEarlierStages?: (input: {
		organizationId: string;
		deputyEmployeeId: string;
		approvalRequestIds: string[];
	}) => Promise<Set<string>>;
}

interface ApprovalInboxCursor {
	type?: ApprovalInboxType;
	riskLevel: ApprovalInboxRiskLevel;
	priority: UnifiedApprovalItem["priority"];
	createdAt: string;
	id: string;
}

interface GetApprovalInboxDetailFromRequestInput {
	now?: Date;
	triagePolicy?: ApprovalTriagePolicy;
	loadTriageEvidence?: ApprovalInboxTriageEvidenceLoader;
	request: {
		id: string;
		reason?: string | null;
		entityType: string;
		entityId: string;
		organizationId: string;
		status: string;
		approverId: string;
	};
	handler: ApprovalTypeHandler;
	loadAbsenceReviewEvidence?: typeof prepareAbsenceReviewEvidence;
	/** The projected work balance after time off in lieu (#1000). */
	loadAbsenceWorkBalance?: typeof prepareAbsenceWorkBalance;
	loadTravelExpenseReviewEvidence?: (input: {
		organizationId: string;
		claimId: string;
	}) => ReturnType<typeof prepareTravelExpenseReviewEvidence>;
	loadTravelExpenseReportReviewEvidence?: (input: {
		organizationId: string;
		reportId: string;
		approvalRequestId?: string;
	}) => ReturnType<typeof prepareTravelExpenseReportReviewEvidence>;
	loadTimeReviewEvidence?: (
		input: Parameters<typeof prepareTimeReviewEvidence>[0],
	) => ReturnType<typeof prepareTimeReviewEvidence>;
	/** A covering deputy's decision of this request (#1016), for the timeline. */
	loadDeputyDecision?: (input: {
		organizationId: string;
		approvalRequestId: string;
		entityId: string;
	}) => Promise<DeputyDecisionView | null>;
}

async function loadDeputyDecisionOfRequest(input: {
	organizationId: string;
	approvalRequestId: string;
	entityId: string;
}): Promise<DeputyDecisionView | null> {
	const decisions = await loadDeputyDecisionsForEntities(db, {
		organizationId: input.organizationId,
		entityIds: [input.entityId],
	});
	return (
		decisions.find((decision) => decision.approvalRequestId === input.approvalRequestId) ?? null
	);
}

/** The decision event reads "by Y (deputy for X)" when a covering deputy decided it. */
function withDeputyDecider(
	detail: ApprovalDetail,
	decision: DeputyDecisionView | null,
): ApprovalDetail {
	if (!decision) return detail;
	const decidedType = decision.decision === "approved" ? "approved" : "rejected";
	return {
		...detail,
		timeline: detail.timeline.map((event) =>
			event.type === decidedType
				? {
						...event,
						performedBy: {
							name: decision.deputy.name,
							image: event.performedBy?.image ?? null,
						},
						actingFor: { name: decision.actingFor.name },
					}
				: event,
		),
	};
}

/**
 * A canonical read as the read service runs it. Without a count, the total is
 * the loaded batch's `totalCount` (a stand-in list given without a count).
 */
interface InboxCanonicalRead {
	workflowTypes?: readonly ApprovalWorkflowType[];
	type: ApprovalInboxType;
	load: (input: CanonicalInboxLoadInput) => Promise<CanonicalInboxApprovalBatch>;
	count?: (input: CanonicalInboxCountInput) => Promise<number>;
}

/**
 * The canonical reads to run: the given reads, with the ordinary work-period
 * read replaced by stand-ins when any are given.
 */
function canonicalReadsWithOrdinaryStandIns(
	reads: readonly CanonicalInboxRead[],
	standIns: {
		load?: (input: CanonicalInboxLoadInput) => Promise<CanonicalInboxApproval[]>;
		count?: (input: CanonicalInboxCountInput) => Promise<number>;
	},
): InboxCanonicalRead[] {
	const { load, count } = standIns;
	if (!load && !count) return [...reads];
	return [
		{ type: "time_entry", load: load ?? (async () => []), count },
		...reads.filter((read) => read !== ordinaryWorkPeriodInboxRead),
	];
}

function isEvidenceAwareRead(read: InboxCanonicalRead): boolean {
	return (
		read.type === "absence_entry" ||
		read.type === "absence_change_request" ||
		read.workflowTypes?.some(
			(kind) => kind === "absence" || kind === "absence_change" || kind === "time_correction",
		) === true
	);
}
const DEFAULT_LIMIT = 50;

const riskRank: Record<ApprovalInboxRiskLevel, number> = {
	high: 0,
	medium: 1,
	low: 2,
};

const priorityRank: Record<UnifiedApprovalItem["priority"], number> = {
	urgent: 0,
	high: 1,
	normal: 2,
	low: 3,
};

const SOURCE_FAILURE_WARNINGS: Record<
	ApprovalInboxSourceFailure,
	{ message: (displayName: string) => string; localized: ApprovalInboxLocalizedText }
> = {
	list: {
		message: (displayName) => `${displayName} approvals could not be loaded.`,
		localized: {
			key: "approvals:approvals.inboxWarning.notLoaded",
			fallback: "These approvals could not be loaded. Lists and totals may be incomplete.",
		},
	},
	count: {
		message: (displayName) => `${displayName} approvals could not be counted.`,
		localized: {
			key: "approvals:approvals.inboxWarning.notCounted",
			fallback: "These approvals could not be counted. Totals may be incomplete.",
		},
	},
	covering: {
		message: (displayName) =>
			`${displayName} approvals of a "Covering for" section could not be loaded.`,
		localized: {
			key: "approvals:approvals.inboxWarning.coveringNotLoaded",
			fallback:
				'These approvals could not be loaded for a "Covering for" section. Totals may be incomplete.',
		},
	},
	// Only a section header's count: every row lists, and no total misses one.
	covering_count: {
		message: (displayName) =>
			`${displayName} approvals of a "Covering for" section could not be counted.`,
		localized: {
			key: "approvals:approvals.inboxWarning.coveringNotCounted",
			fallback:
				'These approvals could not be counted for a "Covering for" section. Its count may be incomplete.',
		},
	},
};

/**
 * Records that a source failed, as one warning per source (#1978): a gap in the list or the
 * totals, never a silent zero. A source's gravest failure names it, whichever came first.
 */
function warnSourceFailed(
	warnings: ApprovalInboxWarning[],
	source: Pick<ApprovalInboxSource, "type" | "displayName">,
	failure: ApprovalInboxSourceFailure,
): void {
	const index = warnings.findIndex((warning) => warning.source === source.type);
	if (index !== -1 && !isGraverSourceFailure(failure, warnings[index].failure)) return;
	const { message, localized } = SOURCE_FAILURE_WARNINGS[failure];
	const warning = { source: source.type, message: message(source.displayName), localized, failure };
	if (index === -1) warnings.push(warning);
	else warnings[index] = warning;
}

export async function getApprovalInboxListFromSources({
	sources: approvalSources,
	params,
	now,
	canonicalReads = [],
	loadCanonicalOrdinaryApprovals,
	countCanonicalOrdinaryApprovals,
	loadDeputyDecidedEarlierStages: loadDecidedEarlier = async () => new Set<string>(),
	triagePolicy = DEFAULT_APPROVAL_TRIAGE_POLICY,
	loadTriageEvidence = unknownApprovalInboxTriageEvidence,
	uncutCoveringSections = false,
	countsOnly = false,
	complianceExceptionRead,
}: GetApprovalInboxListFromSourcesInput): Promise<ApprovalInboxListResult> {
	// Managing Compliance alone is no approver right (#1977): no approvals, only exceptions. Nor
	// is deciding by a kind's own current right (#2072): only that kind's reads.
	const approverAccess = !params.complianceExceptionsOnly && !params.currentRightKindsOnly;
	const sources = approverAccess ? approvalSources : [];
	// Covered approvals are listed in their "Covering for" sections, not here.
	const covers = coversByApprover(
		approverAccess && !countsOnly ? params.covering : undefined,
		params.approverId,
	);
	const effectiveNow = now ?? new Date();
	const requestedTypeSet = params.types ? new Set(params.types) : null;
	const selectedSources = sources.filter(
		(source) => !requestedTypeSet || requestedTypeSet.has(source.type),
	);
	// Counting alone lists no source's rows (#1980).
	const listedSources = countsOnly ? [] : selectedSources;
	const reads = approverAccess
		? canonicalReadsWithOrdinaryStandIns(canonicalReads, {
				load: loadCanonicalOrdinaryApprovals,
				count: countCanonicalOrdinaryApprovals,
			})
		: params.currentRightKindsOnly
			? currentRightReads(canonicalReads)
			: [];
	// A read listed under a legacy source's type follows that source's selection.
	const selectedReads = reads.filter(
		(read) =>
			(!requestedTypeSet || requestedTypeSet.has(read.type)) &&
			(selectedSources.some((source) => source.type === read.type) ||
				!sources.some((source) => source.type === read.type)),
	);
	const warnings: ApprovalInboxWarning[] = [];
	const items: ApprovalInboxItem[] = [];
	const counts = Object.fromEntries(
		[...sources, ...reads].map((source) => [source.type, 0]),
	) as ApprovalInboxListResult["counts"];

	const approvalResults = await Promise.all(
		listedSources.map(async (source) => ({
			source,
			approvalsExit: await runtime.runPromiseExit(source.handler.getApprovals(params)),
		})),
	);
	for (const { source, approvalsExit } of approvalResults) {
		if (Exit.isFailure(approvalsExit)) {
			warnSourceFailed(warnings, source, "list");
		} else {
			items.push(
				...(await Promise.all(
					approvalsExit.value
						.filter((approval) => approval.organizationId === params.organizationId)
						.map((approval) =>
							toInboxItem(source, approval, effectiveNow, {
								triagePolicy,
								loadTriageEvidence,
							}),
						),
				)),
			);
		}
	}

	const countResults = await Promise.all(
		sources.map(async (source) => ({
			source,
			countExit: await runtime.runPromiseExit(
				source.handler.getCount(params.approverId, params.organizationId, {
					eligibleApprovalScopes: params.eligibleApprovalScopes,
					includeAllApprovers: params.includeAllApprovers,
					requesterEmployeeIds: params.requesterEmployeeIds,
				}),
			),
		})),
	);
	for (const { source, countExit } of countResults) {
		counts[source.type] = Exit.isSuccess(countExit) ? countExit.value : 0;
		if (Exit.isFailure(countExit)) warnSourceFailed(warnings, source, "count");
	}

	const pending = (params.status ?? "pending") === "pending";
	const cursor = parseCursor(params.cursor);
	const limit = getEffectiveLimit(params.limit);
	const canonicalFilters = normalizeCanonicalFilters(params);
	const selectedReadSet = new Set(selectedReads);
	// Canonical reads hold only pending assignments; each is counted under its type.
	const canonicalResults = await Promise.all(
		reads.map(async (read) => {
			const listed = !countsOnly && pending && selectedReadSet.has(read);
			const approvals: CanonicalInboxApprovalBatch = listed
				? await read.load({
						approverId: params.approverId,
						organizationId: params.organizationId,
						eligibleApprovalScopes: params.eligibleApprovalScopes,
						includeAllApprovers: params.includeAllApprovers,
						filters: canonicalFilters,
						limit: limit + 1,
						...(isEvidenceAwareRead(read) ? { evaluateBeforePagination: true } : {}),
						cursor: isEvidenceAwareRead(read) ? undefined : (cursor ?? undefined),
						now: effectiveNow,
					})
				: [];
			const total = read.count
				? await read.count({
						approverId: params.approverId,
						organizationId: params.organizationId,
						eligibleApprovalScopes: params.eligibleApprovalScopes,
						includeAllApprovers: params.includeAllApprovers,
						filters: canonicalFilters,
						now: effectiveNow,
					})
				: (approvals.totalCount ?? approvals.length);
			return { read, approvals, total };
		}),
	);
	for (const { read, approvals, total } of canonicalResults) {
		counts[read.type] = (counts[read.type] ?? 0) + total;
		items.push(
			...(await Promise.all(
				approvals.map((approval) =>
					evaluateCanonicalInboxItem(
						approval,
						params.organizationId,
						effectiveNow,
						triagePolicy,
						loadTriageEvidence,
					),
				),
			)),
		);
	}

	if (complianceExceptionRead) {
		const compliance = await loadComplianceExceptionInboxRows({
			read: complianceExceptionRead,
			params,
			listed: !countsOnly && (!requestedTypeSet || requestedTypeSet.has("compliance_exception")),
			filters: canonicalFilters,
			cursor: cursor ?? undefined,
			limit,
			now: effectiveNow,
		});
		counts.compliance_exception = compliance.total;
		items.push(...compliance.items);
	}

	const sortedItems = items
		.map((item) => markOwnRequest(item, params.approverId))
		.sort(compareInboxItems);
	const cursorFilteredItems = cursor
		? sortedItems.filter((item) => compareInboxItemToCursor(item, cursor) > 0)
		: sortedItems;
	const pagedItems = cursorFilteredItems.slice(0, limit);
	const hasMore = cursorFilteredItems.length > limit;
	const lastItem = pagedItems.at(-1);
	const covering =
		pending && covers.size > 0
			? await loadCoveringSections({
					covers: [...covers.values()],
					params,
					sources: selectedSources,
					canonicalReads: selectedReads,
					loadDecidedEarlier,
					now: effectiveNow,
					triagePolicy,
					loadTriageEvidence,
					uncut: uncutCoveringSections,
					onSourceFailed: (source) => warnSourceFailed(warnings, source, "covering"),
					onSourceCountFailed: (source) => warnSourceFailed(warnings, source, "covering_count"),
				})
			: undefined;

	return {
		...(covering ? { covering } : {}),
		items: pagedItems,
		nextCursor:
			hasMore && lastItem
				? JSON.stringify({
						riskLevel: lastItem.triage.riskLevel,
						priority: lastItem.triage.priority,
						createdAt: lastItem.timing.createdAt,
						id: lastItem.id,
						type: lastItem.type,
					})
				: null,
		hasMore,
		total: Object.values(counts).reduce((total, count) => total + count, 0),
		counts,
		supportedTypes: [
			...new Set([
				...[...sources, ...reads].map((source) => source.type),
				// Only a viewer who sees compliance exceptions gets their type filter (#1977).
				...(complianceExceptionRead && params.complianceExceptionScope
					? (["compliance_exception"] as const)
					: []),
			]),
		],
		warnings,
	};
}

/**
 * The viewer's compliance exceptions (#1977): a page of the selected status when the type is
 * listed, and the pending count. Without a scope the viewer sees none.
 */
async function loadComplianceExceptionInboxRows(input: {
	read: ComplianceExceptionInboxRead;
	params: ApprovalInboxListParams;
	listed: boolean;
	filters: OrdinaryCanonicalListFilters | undefined;
	cursor: ApprovalInboxCursor | undefined;
	limit: number;
	now: Date;
}): Promise<{ items: ApprovalInboxItem[]; total: number }> {
	const scope = input.params.complianceExceptionScope;
	if (!scope) return { items: [], total: 0 };
	const base = {
		organizationId: input.params.organizationId,
		scope,
		filters: input.filters,
		now: instantFromDate(input.now),
	};
	const [items, total] = await Promise.all([
		input.listed
			? input.read.load({
					...base,
					status: input.params.status ?? "pending",
					cursor: input.cursor,
					limit: input.limit + 1,
				})
			: Promise.resolve([]),
		input.read.count(base),
	]);
	return { items, total };
}

/** The most rows one "Covering for" section lists at once. */
export const COVERING_SECTION_LIMIT = 100;

/**
 * Each "Covering for" section's own rows (#1016): the absent approver's
 * pending approvals of the deputy kinds, under the list's filters, except those
 * the viewer decides in their own right (they are in the viewer's own list,
 * default 8). Four-eyes and own-request marks apply. The count is the rows
 * shown, or the approver's whole pending total when there are more.
 */
async function loadCoveringSections(input: {
	covers: ApprovalInboxCover[];
	params: ApprovalInboxListParams;
	sources: ApprovalInboxSource[];
	/** The list's selected canonical reads; only those of the deputy kinds apply. */
	canonicalReads: readonly InboxCanonicalRead[];
	loadDecidedEarlier: NonNullable<
		GetApprovalInboxListFromSourcesInput["loadDeputyDecidedEarlierStages"]
	>;
	now: Date;
	triagePolicy: ApprovalTriagePolicy;
	loadTriageEvidence?: ApprovalInboxTriageEvidenceLoader;
	/** Every row, not the first `COVERING_SECTION_LIMIT` (#1978). */
	uncut?: boolean;
	/** A source whose covered list failed: the sections may miss its approvals. */
	onSourceFailed: (source: ApprovalInboxSource) => void;
	/** A source whose covered count failed: a section's header count may miss its approvals. */
	onSourceCountFailed: (source: ApprovalInboxSource) => void;
}): Promise<ApprovalInboxCoveringSection[]> {
	const { params } = input;
	const deputySources = input.sources.filter((source) => isDeputyDecisionEntityType(source.type));
	const deputyReads = input.canonicalReads.filter((read) => isDeputyDecisionEntityType(read.type));
	const covers = new Map(input.covers.map((cover) => [cover.approverId, cover]));
	return await Promise.all(
		input.covers.map(async (cover) => {
			const sectionParams: ApprovalInboxListParams = {
				...params,
				approverId: cover.approverId,
				status: "pending",
				limit: COVERING_SECTION_LIMIT + 1,
				cursor: undefined,
				covering: undefined,
				eligibleApprovalScopes: undefined,
				includeAllApprovers: undefined,
				coveredApproverIds: undefined,
			};
			// Legacy sources and canonical reads are independent pooled reads.
			const [loaded, canonicalBatches] = await Promise.all([
				Promise.all(
					deputySources.map(async (source) => {
						const exit = await runtime.runPromiseExit(source.handler.getApprovals(sectionParams));
						if (Exit.isFailure(exit)) input.onSourceFailed(source);
						return Exit.isSuccess(exit)
							? await Promise.all(
									exit.value
										.filter((approval) => approval.organizationId === params.organizationId)
										.map(async (approval) => ({
											item: await toInboxItem(source, approval, input.now, {
												triagePolicy: input.triagePolicy,
												loadTriageEvidence: input.loadTriageEvidence,
											}),
											approverId: approval.approverId,
											requesterEmployeeId: approval.requester.id,
										})),
								)
							: [];
					}),
				),
				Promise.all(
					deputyReads.map(
						async (read) =>
							await Promise.all(
								(
									await read.load({
										approverId: cover.approverId,
										organizationId: params.organizationId,
										filters: normalizeCanonicalFilters(params),
										limit: COVERING_SECTION_LIMIT + 1,
										...(isEvidenceAwareRead(read) ? { evaluateBeforePagination: true } : {}),
										now: input.now,
									})
								).map(async (approval) => ({
									item: await evaluateCanonicalInboxItem(
										approval,
										params.organizationId,
										input.now,
										input.triagePolicy,
										input.loadTriageEvidence,
									),
									approverId: approval.decisionTarget?.approverId,
									requesterEmployeeId: approval.decisionTarget?.requesterEmployeeId,
								})),
							),
					),
				),
			]);
			const candidates = [...loaded.flat(), ...canonicalBatches.flat()];
			const truncated = [...loaded, ...canonicalBatches].some(
				(rows) => rows.length > COVERING_SECTION_LIMIT,
			);
			const rows = candidates.flatMap((candidate) => {
				if (viewerHasOwnRight(params, candidate)) return [];
				const item = markCoveringFor(candidate.item, candidate.approverId, covers);
				return item.coveringFor ? [markOwnRequest(item, params.approverId)] : [];
			});
			const decidedEarlier =
				rows.length > 0
					? await input.loadDecidedEarlier({
							organizationId: params.organizationId,
							deputyEmployeeId: params.approverId,
							approvalRequestIds: rows.map((row) => row.id),
						})
					: new Set<string>();
			const sorted = rows
				.map((row) => (decidedEarlier.has(row.id) ? markDecidedEarlierStage(row) : row))
				.sort(compareInboxItems);
			const shown = input.uncut ? sorted : sorted.slice(0, COVERING_SECTION_LIMIT);
			const hasMore = truncated || sorted.length > COVERING_SECTION_LIMIT;
			const count = hasMore
				? ((
						await countCoveringSections({
							covers: [cover],
							organizationId: params.organizationId,
							sources: deputySources,
							canonicalReads: deputyReads,
							now: input.now,
							onSourceFailed: input.onSourceCountFailed,
						})
					)[0]?.count ?? shown.length)
				: shown.length;
			return { ...cover, count, rows: shown, hasMore };
		}),
	);
}

/**
 * Each covered approver's pending total: every pending approval of the deputy
 * kinds assigned to them, exactly as their own inbox counts it.
 */
async function countCoveringSections(input: {
	covers: ApprovalInboxCover[];
	organizationId: string;
	sources: ApprovalInboxSource[];
	canonicalReads: readonly InboxCanonicalRead[];
	now: Date;
	/** A source whose count failed: the total misses its approvals. */
	onSourceFailed?: (source: ApprovalInboxSource) => void;
}): Promise<Array<ApprovalInboxCover & { count: number }>> {
	const deputySources = input.sources.filter((source) => isDeputyDecisionEntityType(source.type));
	const deputyReads = input.canonicalReads.filter((read) => isDeputyDecisionEntityType(read.type));
	return await Promise.all(
		input.covers.map(async (cover) => {
			const [counts, canonical] = await Promise.all([
				Promise.all(
					deputySources.map(async (source) => {
						const exit = await runtime.runPromiseExit(
							source.handler.getCount(cover.approverId, input.organizationId, {}),
						);
						if (Exit.isFailure(exit)) input.onSourceFailed?.(source);
						return Exit.isSuccess(exit) ? exit.value : 0;
					}),
				),
				Promise.all(
					deputyReads.map((read) =>
						read.count
							? read.count({
									approverId: cover.approverId,
									organizationId: input.organizationId,
									now: input.now,
								})
							: 0,
					),
				),
			]);
			return {
				approverId: cover.approverId,
				approverName: cover.approverName,
				count: [...counts, ...canonical].reduce((sum, value) => sum + value, 0),
			};
		}),
	);
}

/**
 * How many approvals wait for this absent approver in their covering deputy's
 * "Covering for" section: the same count the section shows (#1016), for the
 * cover start summary (#1018).
 */
export async function countCoveredApproverPending(input: {
	organizationId: string;
	approverId: string;
	now: Instant;
}): Promise<number> {
	const [section] = await countCoveringSections({
		covers: [{ approverId: input.approverId, approverName: "" }],
		organizationId: input.organizationId,
		sources: getSupportedInboxSources(),
		canonicalReads: CANONICAL_INBOX_READS,
		// The handlers' count boundary takes a Date.
		now: dateFromInstant(input.now),
	});
	return section?.count ?? 0;
}

/** What a caller may hold fixed for one read: its clock, triage policy and evidence (#1978). */
export type ApprovalInboxListReadOptions = Pick<
	GetApprovalInboxListFromSourcesInput,
	"now" | "triagePolicy" | "loadTriageEvidence" | "uncutCoveringSections"
>;

export async function getApprovalInboxList(
	params: ApprovalInboxListParams,
	options: ApprovalInboxListReadOptions = {},
): Promise<ApprovalInboxListResult> {
	return getApprovalInboxListFromSources({
		sources: getSupportedInboxSources(),
		params,
		canonicalReads: CANONICAL_INBOX_READS,
		now: options.now,
		triagePolicy:
			options.triagePolicy ??
			(await getEffectiveApprovalTriagePolicy({
				organizationId: params.organizationId,
			})),
		loadTriageEvidence: options.loadTriageEvidence ?? loadCurrentApprovalTriageEvidence,
		uncutCoveringSections: options.uncutCoveringSections,
		loadDeputyDecidedEarlierStages: (input) => loadDeputyDecidedEarlierStages(db, input),
		complianceExceptionRead: complianceExceptionInboxRead,
	});
}

/**
 * The viewer's pending counts and total exactly as `getApprovalInboxList` counts them, with the
 * sources whose count failed among its warnings (#1980). It skips the list reads, the triage
 * policy and evidence, and "Covering for" sections. It is not row-free for every source: a
 * source whose own count reads its rows (the legacy time-correction handler counts through
 * `getApprovals`) still does. For a caller that shows only the total.
 */
export async function getApprovalInboxTotals(
	params: Omit<ApprovalInboxListParams, "limit" | "cursor">,
	options: Pick<ApprovalInboxListReadOptions, "now"> = {},
): Promise<Pick<ApprovalInboxListResult, "counts" | "total" | "warnings">> {
	const { counts, total, warnings } = await getApprovalInboxListFromSources({
		sources: getSupportedInboxSources(),
		// No page is read; the list's params still name one.
		params: { ...params, limit: 1 },
		canonicalReads: CANONICAL_INBOX_READS,
		now: options.now,
		countsOnly: true,
		complianceExceptionRead: complianceExceptionInboxRead,
	});
	return { counts, total, warnings };
}

function normalizeCanonicalFilters(
	params: ApprovalInboxListParams,
): OrdinaryCanonicalListFilters | undefined {
	const search = params.search?.trim().toLocaleLowerCase("en-US") || undefined;
	const normalizedMinAgeDays =
		typeof params.minAgeDays === "number" &&
		Number.isFinite(params.minAgeDays) &&
		params.minAgeDays > 0
			? Math.floor(params.minAgeDays)
			: undefined;
	const minAgeDays =
		normalizedMinAgeDays && normalizedMinAgeDays > 0 ? normalizedMinAgeDays : undefined;
	const filters: OrdinaryCanonicalListFilters = {
		teamId: params.teamId || undefined,
		requesterEmployeeIds: params.requesterEmployeeIds,
		priority: params.priority,
		minAgeDays,
		dateRange: params.dateRange,
		search,
	};
	return Object.values(filters).some((value) => value !== undefined) ? filters : undefined;
}

/**
 * The badge's pending counts. Only a viewer who covers for someone needs the list read, for the
 * "Covering for" rows; everyone else is counted alone, since the sidebar asks on every page load.
 */
export async function getApprovalInboxCounts(
	params: ApprovalInboxListParams,
): Promise<ApprovalInboxListResult["counts"]> {
	if (!params.covering?.length) return (await getApprovalInboxTotals(params)).counts;
	return countsWithCoveringSections(await getApprovalInboxList({ ...params, limit: 1 }));
}

/**
 * The per-type pending counts of the viewer's own list plus their "Covering
 * for" sections' rows (#1016): the work waiting for them, as the badge shows it.
 */
export function countsWithCoveringSections(
	result: Pick<ApprovalInboxListResult, "counts" | "covering">,
): ApprovalInboxListResult["counts"] {
	const counts = { ...result.counts };
	for (const row of (result.covering ?? []).flatMap((section) => section.rows)) {
		counts[row.type] = (counts[row.type] ?? 0) + 1;
	}
	return counts;
}

/**
 * The viewer's own items and their "Covering for" sections' rows as one list (#1978), in
 * the inbox's order: risk, priority, then age. The rows the counts above add up.
 */
export function itemsWithCoveringSections(
	result: Pick<ApprovalInboxListResult, "items" | "covering">,
): ApprovalInboxItem[] {
	return [...result.items, ...(result.covering ?? []).flatMap((section) => section.rows)].sort(
		compareInboxItems,
	);
}

export async function getApprovalInboxDetailFromRequest({
	request,
	handler,
	loadAbsenceReviewEvidence = prepareAbsenceReviewEvidence,
	loadAbsenceWorkBalance = prepareAbsenceWorkBalance,
	loadTravelExpenseReviewEvidence = prepareTravelExpenseReviewEvidence,
	loadTravelExpenseReportReviewEvidence = (input) =>
		prepareTravelExpenseReportReviewEvidence(input),
	loadTimeReviewEvidence = prepareTimeReviewEvidence,
	loadDeputyDecision = loadDeputyDecisionOfRequest,
	now,
	triagePolicy = DEFAULT_APPROVAL_TRIAGE_POLICY,
	loadTriageEvidence = unknownApprovalInboxTriageEvidence,
}: GetApprovalInboxDetailFromRequestInput): Promise<ApprovalInboxDetailResult> {
	if (!isSupportedInboxType(request.entityType)) {
		throw new ApprovalInboxBadRequestError("Unsupported approval type");
	}
	if (handler.type !== request.entityType) {
		throw new ApprovalInboxBadRequestError("Approval detail mismatch");
	}

	const handlerDetail = await runtime.runPromise(
		handler.getDetail(request.entityId, request.organizationId, {
			approvalId: request.id,
		}),
	);
	validateDetailMatchesRequest(handlerDetail, request);
	const detail =
		(request.status === "approved" || request.status === "rejected") &&
		isDeputyDecisionEntityType(request.entityType)
			? withDeputyDecider(
					handlerDetail,
					await loadDeputyDecision({
						organizationId: request.organizationId,
						approvalRequestId: request.id,
						entityId: request.entityId,
					}),
				)
			: handlerDetail;

	const source: ApprovalInboxSource = {
		type: request.entityType,
		displayName: handler.displayName,
		supportsBulkApprove: handler.supportsBulkApprove,
		handler,
	};
	const item = await toInboxItem(source, detail.approval, now, {
		inDetail: true,
		triagePolicy,
		loadTriageEvidence,
	});
	let actions = isOrphanedTimeCorrectionDetail(detail)
		? { ...item.capabilities, canApprove: false, canBulkApprove: false }
		: item.capabilities;
	let review: {
		sections: ApprovalInboxDetailSection[];
		decisionsBlocked: boolean;
	} | null = null;
	// The request's submitted revision and committed results (#325). With
	// evidence, the live correction reconstruction (UTC clock times from current
	// rows) would contradict the submitted proposal and is not built.
	const timeEvidence =
		request.entityType === "time_entry"
			? await loadTimeReviewEvidence({
					organizationId: request.organizationId,
					approvalRequestId: request.id,
					workPeriodId: request.entityId,
					requestPending: request.status === "pending",
					kind: timeApprovalKindOf(detail.entity),
				})
			: null;
	const sections = buildDetailSections(detail, {
		liveCorrection: !(
			timeEvidence?.status === "evidenced" && timeEvidence.kind === "time_correction"
		),
	});
	// The reason belongs to this already authorized exact request.
	if (
		request.entityType === "time_entry" &&
		timeApprovalKindOf(detail.entity) === "time_correction" &&
		!isOrdinaryTimeApprovalDetail(detail) &&
		request.reason?.trim()
	) {
		sections.splice(1, 0, {
			type: "text",
			title: {
				key: "approvals:approvals.submittedReason",
				fallback: "Submitted reason",
			},
			body: request.reason,
		});
	}

	if (request.entityType === "absence_entry") {
		const evidence = await loadAbsenceReviewEvidence({
			organizationId: request.organizationId,
			entity: detail.entity,
		});
		if (evidence) review = buildAbsenceReviewSections(evidence);
		// Shown for the employee's own projection; never a reason to hold the decision.
		const workBalance = await loadAbsenceWorkBalance({
			organizationId: request.organizationId,
			entity: detail.entity,
		}).catch(() => null);
		if (workBalance) {
			const workBalanceSections = buildAbsenceWorkBalanceSections(workBalance);
			review = review
				? { ...review, sections: [...review.sections, ...workBalanceSections] }
				: { sections: workBalanceSections, decisionsBlocked: false };
		}
	} else if (request.entityType === "travel_expense_claim") {
		// The claim's frozen submission and decision history (#296).
		review = buildTravelExpenseReviewSections(
			await loadTravelExpenseReviewEvidence({
				organizationId: request.organizationId,
				claimId: request.entityId,
			}),
		);
	} else if (request.entityType === "travel_expense_report") {
		// The whole report's frozen submission (#602); never the live draft rows.
		review = buildTravelExpenseReportReviewSections(
			await loadTravelExpenseReportReviewEvidence({
				organizationId: request.organizationId,
				reportId: request.entityId,
				// An earlier cycle's request shows the facts its reviewer saw.
				approvalRequestId: request.id,
			}),
		);
	} else if (timeEvidence) {
		review = buildTimeReviewSections(timeEvidence);
	}
	if (request.entityType === "absence_entry") {
		// Who covers during the absence (#1011), after what was submitted.
		sections.splice(1, 0, buildAbsenceDeputySection(absenceDeputyOf(detail.entity)));
	}
	if (review) {
		sections.splice(1, 0, ...review.sections);
		if (review.decisionsBlocked) {
			// The server holds these decisions too; the UI only mirrors that.
			actions = {
				...actions,
				canApprove: false,
				canReject: false,
				canBulkApprove: false,
			};
		}
	}

	return {
		item,
		sections,
		actions,
	};
}

export async function getApprovalInboxDetail({
	approvalId,
	organizationId,
	approverId,
	includeAllApprovers,
	eligibleApprovalScopes,
	covering,
	database = db,
	canonicalReads = CANONICAL_INBOX_READS,
	loadCanonicalOrdinaryApprovals,
	triagePolicy,
	loadTriageEvidence,
	complianceExceptionScope,
	complianceExceptionsOnly,
	currentRightKindsOnly,
	now,
}: {
	approvalId: string;
	organizationId: string;
	/** The compliance exceptions the viewer sees (#1977); none without one. */
	complianceExceptionScope?: ComplianceExceptionInboxScope | null;
	/** The viewer only manages Compliance (#1977): nothing but a compliance exception opens. */
	complianceExceptionsOnly?: boolean;
	/**
	 * The viewer has no approver access but decides by a kind's own current right (#2072): only
	 * that kind's assignments open (and compliance exceptions within their scope).
	 */
	currentRightKindsOnly?: boolean;
	now?: Date;
	triagePolicy?: ApprovalTriagePolicy;
	loadTriageEvidence?: ApprovalInboxTriageEvidenceLoader;
	approverId?: string;
	includeAllApprovers?: boolean;
	eligibleApprovalScopes?: ApprovalQueryParams["eligibleApprovalScopes"];
	/** Absent approvers the viewer covers for (#1016); canonical reads only. */
	covering?: ApprovalInboxCover[];
	/** Opens approval requests, and compliance exceptions through their adapter (#1977). */
	database?: Pick<typeof db, "query"> & CanonicalInboxReadDatabase;
	/** The canonical kinds' inbox reads (#1058) an assignment id is looked up in. */
	canonicalReads?: readonly CanonicalInboxRead[];
	/** Stands in for the ordinary work-period read's list. */
	loadCanonicalOrdinaryApprovals?: (
		input: Parameters<typeof loadOrdinaryCanonicalApprovals>[0],
	) => Promise<OrdinaryCanonicalApproval[]>;
}): Promise<ApprovalInboxDetailResult> {
	const request = await database.query.approvalRequest.findFirst({
		where: and(
			eq(approvalRequest.id, approvalId),
			eq(approvalRequest.organizationId, organizationId),
		),
	});

	if (!request) {
		// A compliance exception is opened by its adapter, within the viewer's scope (#1977).
		if (complianceExceptionScope) {
			const exception = await loadComplianceExceptionInboxDetail({
				organizationId,
				scope: complianceExceptionScope,
				exceptionId: approvalId,
				...(now ? { now: instantFromDate(now) } : {}),
				database,
			});
			if (exception) return exception;
		}
		if (!approverId || complianceExceptionsOnly) {
			throw new ApprovalInboxBadRequestError("Approval not found");
		}
		const covers = coversByApprover(currentRightKindsOnly ? undefined : covering, approverId);
		const reads = currentRightKindsOnly
			? currentRightReads(canonicalReads)
			: canonicalReadsWithOrdinaryStandIns(canonicalReads, {
					load: loadCanonicalOrdinaryApprovals,
				});
		// An assignment belongs to one kind: the first read that lists it opens it.
		for (const read of reads) {
			const canonical = await read.load({
				approverId,
				organizationId,
				includeAllApprovers,
				eligibleApprovalScopes,
				...(covers.size > 0 ? { coveredApproverIds: [...covers.keys()] } : {}),
				assignmentId: approvalId,
				limit: 1,
			});
			const approval = canonical.find((candidate) => candidate.item.id === approvalId);
			if (!approval) continue;
			const evaluated = await evaluateCanonicalInboxItem(
				{ ...approval, item: approval.detail.item },
				organizationId,
				undefined,
				triagePolicy ??
					(isEvidenceAwareRead(read)
						? await getEffectiveApprovalTriagePolicy({ organizationId })
						: DEFAULT_APPROVAL_TRIAGE_POLICY),
				loadTriageEvidence ?? loadCurrentApprovalTriageEvidence,
			);
			const item = markCoveringFor(
				evaluated,
				approval.decisionTarget?.approverId,
				covers,
				viewerHasOwnRight(
					{ approverId, includeAllApprovers, eligibleApprovalScopes },
					{
						approverId: approval.decisionTarget?.approverId,
						requesterEmployeeId: approval.decisionTarget?.requesterEmployeeId,
					},
				),
			);
			return item === approval.detail.item ? approval.detail : { ...approval.detail, item };
		}
		throw new ApprovalInboxBadRequestError("Approval not found");
	}
	if (complianceExceptionsOnly || currentRightKindsOnly) {
		throw new ApprovalInboxBadRequestError("Approval not found");
	}
	if (
		approverId &&
		!includeAllApprovers &&
		request.approverId !== approverId &&
		!(
			eligibleApprovalScopes?.some(
				(scope) =>
					scope.requesterEmployeeId === request.requestedBy &&
					scope.eligibleApproverIds.includes(approverId) &&
					scope.eligibleApproverIds.includes(request.approverId),
			) ?? false
		)
	) {
		throw new ApprovalInboxBadRequestError("Approval not found");
	}

	const handler = getSupportedInboxHandler(request.entityType);
	if (!handler) {
		throw new ApprovalInboxBadRequestError("Unsupported approval type");
	}

	return getApprovalInboxDetailFromRequest({
		request,
		handler,
		triagePolicy: triagePolicy ?? (await getEffectiveApprovalTriagePolicy({ organizationId })),
		loadTriageEvidence: loadTriageEvidence ?? loadCurrentApprovalTriageEvidence,
	});
}

function validateDetailMatchesRequest(
	detail: ApprovalDetail,
	request: GetApprovalInboxDetailFromRequestInput["request"],
): void {
	if (
		detail.approval.id !== request.id ||
		detail.approval.entityId !== request.entityId ||
		detail.approval.approvalType !== request.entityType ||
		detail.approval.organizationId !== request.organizationId ||
		detail.approval.approverId !== request.approverId ||
		detail.approval.status !== request.status
	) {
		throw new ApprovalInboxBadRequestError("Approval detail mismatch");
	}
}

async function toInboxItem(
	source: ApprovalInboxSource,
	approval: UnifiedApprovalItem,
	now: Date | undefined,
	options: {
		inDetail?: boolean;
		triagePolicy?: ApprovalTriagePolicy;
		loadTriageEvidence?: ApprovalInboxTriageEvidenceLoader;
	} = {},
): Promise<ApprovalInboxItem> {
	// Outside the detail view, an approval needing its acceptances is not offered (#604).
	const quickApproveBlocked = approval.requiresDetailReview === true && !options.inDetail;
	const context = {
		organizationId: approval.organizationId,
		requestId: approval.id,
		entityId: approval.entityId,
		revision: null,
		scope: "submitted_request",
	};
	const triage = await resolveApprovalInboxTriage({
		target: {
			context,
			requestKind:
				approval.triage?.requestKind ??
				(source.type === "absence_entry"
					? "absence"
					: source.type === "absence_change_request"
						? "absence_change"
						: "other"),
			type: source.type,
			priority: approval.priority,
			status: approval.status,
			createdAt: approval.createdAt,
			requesterEmployeeId: approval.requester.id,
			authority: "compatibility_request",
			sourceTriage: approval.triage,
		},
		now,
		policy: options.triagePolicy ?? DEFAULT_APPROVAL_TRIAGE_POLICY,
		loadEvidence: options.loadTriageEvidence,
	});

	return {
		id: approval.id,
		type: source.type,
		entityId: approval.entityId,
		status: approval.status,
		...(approval.closedAs ? { closedAs: approval.closedAs } : {}),
		requester: {
			id: approval.requester.id,
			name: approval.requester.name,
			email: approval.requester.email,
			image: approval.requester.image,
			teamId: approval.requester.teamId,
		},
		summary: {
			title: approval.display.title,
			subtitle: approval.display.subtitle,
			detail: approval.display.summary,
			badge: approval.display.badge ?? null,
			...(approval.display.stage ? { stage: approval.display.stage } : {}),
			...(approval.display.localized
				? {
						localized: {
							title: approval.display.localized.title,
							subtitle: approval.display.localized.subtitle,
							detail: approval.display.localized.summary,
							...(approval.display.localized.badge
								? { badge: approval.display.localized.badge }
								: {}),
						},
					}
				: {}),
		},
		timing: {
			createdAt: serializeDate(approval.createdAt) ?? "",
			resolvedAt: serializeDate(approval.resolvedAt),
			slaDeadline: serializeDate(approval.sla.deadline),
			ageDays: getAgeDays({ createdAt: approval.createdAt, now }),
		},
		triage,
		capabilities: {
			canApprove:
				approval.status === "pending" && approval.isActionable !== false && !quickApproveBlocked,
			canReject: approval.status === "pending" && approval.isActionable !== false,
			canBulkApprove:
				approval.status === "pending" &&
				approval.isActionable !== false &&
				source.supportsBulkApprove &&
				approval.requiresDetailReview !== true,
			requiresRejectReason: true,
			...(approval.requiresDetailReview ? { requiresDetailReview: true } : {}),
		},
	};
}

/** A request's status in the report pages' wording (#687), never the raw value. */
const REQUEST_STATUS_TEXT: Record<
	ApprovalInboxStatus | "returned" | "withdrawn",
	ApprovalInboxLocalizedText
> = {
	pending: {
		key: "approvals:approvals.requestStatusPending",
		fallback: "Awaiting review",
	},
	approved: {
		key: "approvals:approvals.requestStatusApproved",
		fallback: "Approved",
	},
	rejected: {
		key: "approvals:approvals.requestStatusRejected",
		fallback: "Rejected",
	},
	returned: {
		key: "approvals:approvals.requestStatusReturned",
		fallback: "Returned for changes",
	},
	withdrawn: {
		key: "approvals:approvals.requestStatusWithdrawn",
		fallback: "Withdrawn",
	},
};

function absenceDeputyOf(entity: unknown): AbsenceDeputyView | null {
	if (typeof entity !== "object" || entity === null) return null;
	const deputy = (entity as { deputy?: unknown }).deputy;
	if (typeof deputy !== "object" || deputy === null) return null;
	const { id, name, canDecideApprovals } = deputy as Record<string, unknown>;
	return typeof id === "string" &&
		typeof name === "string" &&
		typeof canDecideApprovals === "boolean"
		? { id, name, canDecideApprovals }
		: null;
}

function buildDetailSections(
	detail: ApprovalDetail,
	options: { liveCorrection: boolean },
): ApprovalInboxDetailSection[] {
	const stage = detail.approval.display.stage;
	const useDisplayLocalTimelineIds = isOrdinaryTimeApprovalDetail(detail);
	const { localized } = detail.approval.display;
	const sections: ApprovalInboxDetailSection[] = [
		{
			type: "key_value",
			title: { key: "approvals:approvals.request", fallback: "Request" },
			rows: [
				{
					label: { key: "approvals:approvals.requestType", fallback: "Type" },
					// A localized title names the kind as specifically as the list row.
					value: localized?.title ?? detail.approval.typeName,
				},
				{
					label: {
						key: "approvals:approvals.requestSummary",
						fallback: "Summary",
					},
					value: localized?.summary ?? detail.approval.display.summary,
				},
				{
					label: {
						key: "approvals:approvals.requestStatus",
						fallback: "Status",
					},
					// A returned or withdrawn report cycle is not a rejection (#603).
					value: REQUEST_STATUS_TEXT[detail.approval.closedAs ?? detail.approval.status],
				},
				...(stage
					? [
							{
								label: {
									key: "approvals:approvals.requestStage",
									fallback: "Stage",
								},
								value: `${stage.name} (${stage.order})`,
							},
						]
					: []),
			],
		},
	];
	const timeRequestWarning = getTimeRequestWarning(detail.entity);
	if (timeRequestWarning) {
		sections.push({
			type: "callout",
			title: "Reconciliation required",
			body: timeRequestWarning,
			tone: "warning",
		});
	}

	if (options.liveCorrection) sections.push(...buildTimeCorrectionDetailSections(detail));

	if (detail.timeline.length > 0) {
		sections.push({
			type: "timeline",
			title: { key: "approvals:approvals.timeline", fallback: "Timeline" },
			events: detail.timeline.map((event, index) => ({
				id: useDisplayLocalTimelineIds ? `timeline-${event.type}-${index + 1}` : event.id,
				label: event.message,
				at: serializeDate(event.timestamp) ?? "",
				actorName: event.performedBy?.name ?? null,
				...(event.actingFor ? { actingForName: event.actingFor.name } : {}),
			})),
		});
	}

	return sections;
}

function isOrdinaryTimeApprovalDetail(detail: ApprovalDetail): boolean {
	if (
		detail.approval.approvalType !== "time_entry" ||
		typeof detail.entity !== "object" ||
		detail.entity === null
	) {
		return false;
	}

	const entity = detail.entity as {
		timeApprovalKind?: unknown;
		timeRequestHasOrdinaryEvidence?: unknown;
	};
	return (
		entity.timeApprovalKind === "manual_time_submission" ||
		entity.timeApprovalKind === "policy_clock_out" ||
		entity.timeRequestHasOrdinaryEvidence === true
	);
}

function timeApprovalKindOf(entity: unknown) {
	if (typeof entity !== "object" || entity === null) return null;
	const kind = (entity as { timeApprovalKind?: unknown }).timeApprovalKind;
	if (isTimeApprovalWorkflowType(kind)) return kind;
	return hasPendingCorrectionDetail(entity) ? "time_correction" : null;
}

function getTimeRequestWarning(entity: unknown): string | null {
	if (typeof entity !== "object" || entity === null || !("timeRequestWarning" in entity)) {
		return null;
	}
	const warning = (entity as { timeRequestWarning?: unknown }).timeRequestWarning;
	return typeof warning === "string" ? warning : null;
}

interface TimeCorrectionReviewDetail {
	action: "edit" | "delete";
	clockIn: { original: Date; requested: Date | null } | null;
	clockOut: { original: Date | null; requested: Date | null } | null;
	metadataChanges?: TimeCorrectionMetadataChanges;
	isOrphaned: boolean;
	timeComparison?: ApprovalInboxTimeComparison;
}

function hasPendingCorrectionDetail(entity: unknown): entity is {
	pendingCorrection: TimeCorrectionReviewDetail;
} {
	return (
		typeof entity === "object" &&
		entity !== null &&
		"pendingCorrection" in entity &&
		typeof (entity as { pendingCorrection?: unknown }).pendingCorrection === "object" &&
		(entity as { pendingCorrection?: unknown }).pendingCorrection !== null
	);
}

function isOrphanedTimeCorrectionDetail(detail: ApprovalDetail) {
	return (
		detail.approval.approvalType === "time_entry" &&
		hasPendingCorrectionDetail(detail.entity) &&
		detail.entity.pendingCorrection.isOrphaned
	);
}

function buildTimeCorrectionDetailSections(detail: ApprovalDetail): ApprovalInboxDetailSection[] {
	if (detail.approval.approvalType !== "time_entry" || !hasPendingCorrectionDetail(detail.entity)) {
		return [];
	}

	const correction = detail.entity.pendingCorrection;
	const rows: Extract<ApprovalInboxDetailSection, { type: "key_value" }>["rows"] = [
		{
			label: { key: "approvals:approvals.action", fallback: "Action" },
			value:
				correction.action === "delete"
					? { key: "approvals:approvals.delete", fallback: "Delete" }
					: { key: "approvals:approvals.edit", fallback: "Edit" },
		},
	];

	if (correction.clockIn && !correction.timeComparison) {
		rows.push({
			label: { key: "approvals:approvals.clockIn", fallback: "Clock in" },
			value: formatCorrectionChange(correction.clockIn.original, correction.clockIn.requested),
			...(correction.clockIn.requested ? {} : { tone: "danger" as const }),
		});
	}

	if (correction.clockOut && !correction.timeComparison) {
		rows.push({
			label: { key: "approvals:approvals.clockOut", fallback: "Clock out" },
			value: formatCorrectionChange(correction.clockOut.original, correction.clockOut.requested),
			...(correction.clockOut.requested ? {} : { tone: "danger" as const }),
		});
	}

	if (correction.metadataChanges?.workLocation) {
		rows.push({
			label: {
				key: "approvals:approvals.workLocation",
				fallback: "Work location",
			},
			value: {
				kind: "change",
				original: {
					kind: "work_location",
					value: correction.metadataChanges.workLocation.original,
				},
				requested: {
					kind: "work_location",
					value: correction.metadataChanges.workLocation.requested,
				},
			},
		});
	}

	if (correction.metadataChanges?.workCategory) {
		rows.push({
			label: {
				key: "approvals:approvals.workCategory",
				fallback: "Work category",
			},
			value: {
				kind: "change",
				original: {
					kind: "work_category",
					value: correction.metadataChanges.workCategory.original,
				},
				requested: {
					kind: "work_category",
					value: correction.metadataChanges.workCategory.requested,
				},
			},
		});
	}

	// Vehicle and odometer readings before and after (#1120).
	if (correction.metadataChanges?.vehicleUse) {
		rows.push({
			label: {
				key: "approvals:approvals.vehicleUse",
				fallback: "Vehicle use",
			},
			value: {
				kind: "change",
				original: {
					kind: "vehicle_use",
					value: correction.metadataChanges.vehicleUse.original,
				},
				requested: {
					kind: "vehicle_use",
					value: correction.metadataChanges.vehicleUse.requested,
				},
			},
		});
		// The same plausibility warnings the employee saw on entry (#1121); never a blocker.
		const warnings = correction.metadataChanges.vehicleUse.warnings ?? [];
		if (warnings.length > 0) {
			rows.push({
				label: {
					key: "approvals:approvals.vehicleUseWarnings",
					fallback: "Please check",
				},
				value: {
					key: "approvals:approvals.vehicleUseWarningList",
					fallback: "{warnings}",
					params: { warnings: warnings.map(vehicleUseWarningReviewText) },
				},
				tone: "warning",
			});
		}
	}

	const sections: ApprovalInboxDetailSection[] = [
		...(correction.timeComparison ? [correction.timeComparison] : []),
		{
			type: "key_value",
			title: {
				key: "approvals:approvals.requestedCorrection",
				fallback: "Requested Correction",
			},
			rows,
		},
	];

	if (correction.isOrphaned) {
		sections.unshift({
			type: "callout",
			title: "Correction data missing",
			body: "This approval references correction entries that no longer exist or no longer match the work period. Reject it or clean up the stale approval request before approving.",
			tone: "danger",
		});
	}

	return sections;
}

function formatCorrectionChange(original: Date | null, requested: Date | null) {
	return `${formatCorrectionTime(original)} -> ${formatCorrectionTime(requested)}`;
}

function formatCorrectionTime(value: Date | null) {
	return value ? getInstantLocalMinuteFields(instantFromDate(value), "UTC").time : "missing";
}

/** The inbox's order: risk, priority, then age. */
export function compareInboxItems(left: ApprovalInboxItem, right: ApprovalInboxItem): number {
	return (
		riskRank[left.triage.riskLevel] - riskRank[right.triage.riskLevel] ||
		priorityRank[left.triage.priority] - priorityRank[right.triage.priority] ||
		left.timing.createdAt.localeCompare(right.timing.createdAt) ||
		left.id.localeCompare(right.id) ||
		left.type.localeCompare(right.type)
	);
}

function compareInboxItemToCursor(item: ApprovalInboxItem, cursor: ApprovalInboxCursor): number {
	return (
		riskRank[item.triage.riskLevel] - riskRank[cursor.riskLevel] ||
		priorityRank[item.triage.priority] - priorityRank[cursor.priority] ||
		item.timing.createdAt.localeCompare(cursor.createdAt) ||
		item.id.localeCompare(cursor.id) ||
		(cursor.type ? item.type.localeCompare(cursor.type) : 0)
	);
}

function getEffectiveLimit(limit: number | undefined): number {
	if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_LIMIT;

	const integerLimit = Math.floor(limit);
	return integerLimit >= 1 ? integerLimit : DEFAULT_LIMIT;
}

function parseCursor(cursor: string | undefined): ApprovalInboxCursor | null {
	if (!cursor) return null;

	try {
		const parsed = JSON.parse(cursor) as Partial<ApprovalInboxCursor>;
		if (
			parsed.riskLevel &&
			parsed.priority &&
			parsed.createdAt &&
			parsed.id &&
			parsed.riskLevel in riskRank &&
			parsed.priority in priorityRank
		) {
			return {
				riskLevel: parsed.riskLevel,
				priority: parsed.priority,
				createdAt: parsed.createdAt,
				id: parsed.id,
				...(parsed.type && isSupportedInboxType(parsed.type) ? { type: parsed.type } : {}),
			};
		}
	} catch {
		return null;
	}

	return null;
}

/** Canonical kind and source identity, independently of its presentation type. */
async function evaluateCanonicalInboxItem(
	approval: CanonicalInboxApproval,
	organizationId: string,
	now: Date | undefined,
	policy: ApprovalTriagePolicy,
	loadEvidence?: ApprovalInboxTriageEvidenceLoader,
): Promise<ApprovalInboxItem> {
	const { item } = approval;
	const kind = approval.decisionTarget?.workflowKind;
	const requestKind =
		kind === "time_correction"
			? "time_correction"
			: kind === "absence"
				? "absence"
				: kind === "absence_change" || item.type === "absence_change_request"
					? "absence_change"
					: "other";
	if (requestKind === "other") return item;
	const triage = await resolveApprovalInboxTriage({
		target: {
			context: {
				organizationId,
				requestId: item.id,
				entityId: item.entityId,
				revision: null,
				scope: "submitted_request",
			},
			requestKind,
			type: item.type,
			priority: item.triage.priority,
			status: item.status,
			createdAt: item.timing.createdAt,
			requesterEmployeeId: item.requester.id,
			authority: "canonical_assignment",
		},
		now,
		policy,
		loadEvidence,
	});
	return { ...item, triage };
}
