import { sql } from "drizzle-orm";
import { db } from "@/db";
import { dateFromInstant, systemClock } from "@/lib/datetime/temporal-core";
import { decidesPersonalDetailsSql } from "@/lib/organization/personal-details/access";
import { ConflictError } from "@/lib/effect/errors";
import type {
	BankAccountView,
	PersonalDetailsRequestCard,
} from "@/lib/organization/personal-details/types";
import { PersonalDetailsRefusal } from "@/lib/organization/personal-details/types";
import { decodeApprovalDatabaseTimestamptz } from "../approval-database-row";
import {
	canonicalInboxCursor,
	canonicalInboxFilters,
	canonicalInboxLimit,
	canonicalInboxOrder,
	canonicalInboxPriority,
	canonicalInboxTarget,
	resultRows,
} from "./canonical-inbox-query";
import type {
	CanonicalInboxApproval,
	CanonicalInboxCountInput,
	CanonicalInboxLoadInput,
	CanonicalInboxRead,
} from "./canonical-inbox-read";
import { getAgeDays } from "./serialization";
import { buildInboxTriage } from "./triage";
import type { ApprovalInboxDetailSection, ApprovalInboxLocalizedText } from "./types";

/*
 * Personal details change requests in the approval inbox (#2072): only the
 * viewer's own assignments, never another approver's (no manager of approvals,
 * eligible approver or covering deputy sees them), and only while the personal
 * details module still lets the viewer decide (`decidesPersonalDetailsSql`, in
 * the query, so pages and counts hold only those). The module supplies the card:
 * the bank account in force today next to the asked one, IBANs masked.
 */

async function personalDetails() {
	return import("@/lib/organization/personal-details/personal-details");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Whose assignments: the viewer's own only. The inbox's decision discovery
 * (every approver, named assignments) is the one exception: it finds an
 * assignment's target, and the card is still checked against its own approver.
 */
function visibility(input: CanonicalInboxLoadInput) {
	if (UUID.test(input.approverId)) {
		return sql`assignment.approver_employee_id = ${input.approverId}::uuid`;
	}
	const discovery =
		input.includeAllApprovers === true &&
		(input.assignmentId !== undefined || (input.assignmentIds?.length ?? 0) > 0);
	return discovery ? sql`true` : sql`false`;
}

function candidateQuery(input: CanonicalInboxLoadInput, now: Date, limited: boolean) {
	return sql`select assignment.id as "assignmentId", assignment.approver_employee_id as "approverId",
			approver.user_id as "approverUserId", workflow.id as "workflowId",
			workflow.organization_id as "organizationId", workflow.requester_employee_id as "requesterId",
			workflow.submitted_at as "submittedAt", workflow.source_id as "requestId",
			stage.label as "stageLabel", stage.stage_order as "stageOrder", requester.team_id as "teamId",
			requester_user.name as "userName", requester_user.email as "userEmail",
			requester_user.image as "userImage"
		from approval_inbox_projection projection
		join approval_workflow workflow on workflow.id = projection.workflow_id and workflow.organization_id = projection.organization_id
		join approval_workflow_stage stage on stage.id = projection.active_stage_id and stage.workflow_id = workflow.id and stage.organization_id = projection.organization_id
		join approval_stage_assignment assignment on assignment.stage_id = stage.id and assignment.workflow_id = workflow.id and assignment.organization_id = projection.organization_id
		join employee approver on approver.id = assignment.approver_employee_id and approver.organization_id = projection.organization_id
		join employee requester on requester.id = workflow.requester_employee_id and requester.organization_id = projection.organization_id
		join "user" requester_user on requester_user.id = requester.user_id
		where projection.organization_id = ${input.organizationId}
			and projection.source_type = 'personal_details_change_request'
			and workflow.source_type = 'personal_details_change_request'
			and workflow.workflow_type = 'personal_details_change'
			and projection.status = 'pending' and workflow.status = 'pending'
			and stage.status = 'pending' and assignment.status = 'pending'
			and workflow.current_stage_order = stage.stage_order
			and ${visibility(input)}
			and ${decidesPersonalDetailsSql({
				organizationId: input.organizationId,
				deciderUserId: sql`approver.user_id`,
				employeeId: sql`requester.id`,
			})}
			${canonicalInboxFilters(input.filters, now)} ${canonicalInboxTarget(input)}
			${limited ? canonicalInboxCursor(input.cursor, now) : sql``}
		order by ${canonicalInboxOrder(now)}
		${limited ? sql`limit ${canonicalInboxLimit(input)}` : sql``}`;
}

/** How many assignments the viewer may still decide: the same rows, before any page. */
async function countCandidates(input: CanonicalInboxCountInput, now: Date): Promise<number> {
	const [row] = resultRows(
		await (input.database ?? db).execute(
			sql`select count(*)::int as "count" from (${candidateQuery(input, now, false)}) candidates`,
		),
	);
	return Number(row?.count ?? 0);
}

const COPY = {
	title: {
		key: "approvals:approvals.personalDetailsChange.title",
		fallback: "Bank account change",
	},
	validFrom: {
		key: "approvals:approvals.personalDetailsChange.validFrom",
		fallback: "Valid from",
	},
	current: {
		key: "approvals:approvals.personalDetailsChange.current",
		fallback: "Current",
	},
	requested: {
		key: "approvals:approvals.personalDetailsChange.requested",
		fallback: "Requested",
	},
	none: {
		key: "approvals:approvals.personalDetailsChange.none",
		fallback: "No bank account on file",
	},
	accountHolder: {
		key: "approvals:approvals.personalDetailsChange.accountHolder",
		fallback: "Account holder",
	},
	iban: { key: "approvals:approvals.personalDetailsChange.iban", fallback: "IBAN" },
	bic: { key: "approvals:approvals.personalDetailsChange.bic", fallback: "BIC" },
	note: { key: "approvals:approvals.personalDetailsChange.note", fallback: "Employee's note" },
	subtitle: {
		key: "approvals:approvals.personalDetailsChange.subtitle",
		fallback: "From {validFrom}",
	},
} satisfies Record<string, ApprovalInboxLocalizedText>;

const masked = (lastFour: string) => `•••• ${lastFour}`;

function accountRows(
	heading: ApprovalInboxLocalizedText,
	account: BankAccountView | null,
): Extract<ApprovalInboxDetailSection, { type: "key_value" }>["rows"] {
	if (!account) return [{ label: heading, value: COPY.none }];
	return [
		{ label: heading, value: account.accountHolder },
		{ label: COPY.iban, value: masked(account.ibanLastFour) },
		{ label: COPY.bic, value: account.bic ?? "—" },
	];
}

function toApproval(
	row: Record<string, unknown>,
	card: PersonalDetailsRequestCard,
	now: Date,
): CanonicalInboxApproval {
	const submittedAt = decodeApprovalDatabaseTimestamptz(row.submittedAt);
	const capabilities = {
		canApprove: true,
		canReject: true,
		canBulkApprove: false,
		requiresRejectReason: true,
	};
	const validFrom = { kind: "plain_date" as const, date: card.validFrom };
	const item = {
		id: String(row.assignmentId),
		type: "personal_details_change_request" as const,
		entityId: card.id,
		status: "pending" as const,
		requester: {
			id: String(row.requesterId),
			name: String(row.userName),
			email: String(row.userEmail),
			image: typeof row.userImage === "string" ? row.userImage : null,
			teamId: typeof row.teamId === "string" ? row.teamId : null,
		},
		summary: {
			title: COPY.title.fallback,
			subtitle: `From ${card.validFrom}`,
			detail: `${masked(card.current?.ibanLastFour ?? "—")} → ${masked(card.proposed.ibanLastFour)}`,
			badge: null,
			stage: { name: String(row.stageLabel), order: Number(row.stageOrder) },
			localized: {
				title: COPY.title,
				subtitle: { ...COPY.subtitle, params: { validFrom } },
				detail: {
					key: "approvals:approvals.personalDetailsChange.detail",
					fallback: "{current} → {requested}",
					params: {
						current: card.current ? masked(card.current.ibanLastFour) : COPY.none,
						requested: masked(card.proposed.ibanLastFour),
					},
				},
			},
		},
		timing: {
			createdAt: submittedAt.toISOString(),
			resolvedAt: null,
			slaDeadline: null,
			ageDays: getAgeDays({ createdAt: submittedAt, now }),
		},
		triage: buildInboxTriage({
			type: "personal_details_change_request",
			priority: canonicalInboxPriority(submittedAt, now),
			status: "pending",
			createdAt: submittedAt,
			now,
		}),
		capabilities,
	};
	const sections: ApprovalInboxDetailSection[] = [
		{
			type: "key_value",
			title: COPY.title,
			rows: [
				{ label: COPY.validFrom, value: validFrom },
				...accountRows(COPY.current, card.current),
				...accountRows(COPY.requested, card.proposed),
				...(card.reason ? [{ label: COPY.note, value: card.reason }] : []),
			],
		},
	];
	return {
		item,
		detail: { item, actions: capabilities, sections },
		decisionTarget: {
			id: item.id,
			targetType: "canonical_assignment",
			entityType: "personal_details_change_request",
			entityId: card.id,
			organizationId: String(row.organizationId),
			approverId: String(row.approverId),
			requesterEmployeeId: item.requester.id,
			status: "pending",
			workflowKind: "personal_details_change",
		},
	};
}

/** The rows with the card the module gives their approver; rows it refuses are left out. */
async function withCards(
	input: CanonicalInboxCountInput,
	rows: Record<string, unknown>[],
	now: Date,
): Promise<CanonicalInboxApproval[]> {
	const details = await personalDetails();
	const cards = new Map<string, PersonalDetailsRequestCard>();
	for (const approverUserId of new Set(rows.map((row) => String(row.approverUserId)))) {
		const own = rows.filter((row) => String(row.approverUserId) === approverUserId);
		for (const card of await details.loadPersonalDetailsRequestCards({
			organizationId: input.organizationId,
			viewerUserId: approverUserId,
			requestIds: own.map((row) => String(row.requestId)),
		})) {
			cards.set(`${approverUserId}:${card.id}`, card);
		}
	}
	return rows.flatMap((row) => {
		const card = cards.get(`${String(row.approverUserId)}:${String(row.requestId)}`);
		return card ? [toApproval(row, card, now)] : [];
	});
}

export const personalDetailsChangeInboxRead: CanonicalInboxRead = {
	type: "personal_details_change_request",
	workflowTypes: ["personal_details_change"],
	async load(input) {
		const now = input.now ?? dateFromInstant(systemClock.nowInstant());
		const database = input.database ?? db;
		const approvals = await withCards(
			input,
			resultRows(await database.execute(candidateQuery(input, now, true))),
			now,
		);
		return Object.assign(approvals, { totalCount: await countCandidates(input, now) });
	},
	async count(input) {
		return countCandidates(input, input.now ?? dateFromInstant(systemClock.nowInstant()));
	},
	async decide(input) {
		const [actor] = resultRows(
			await db.execute(
				sql`select user_id as "userId" from employee where id = ${input.actorEmployeeId}::uuid and organization_id = ${input.target.organizationId}`,
			),
		);
		if (!actor)
			throw new ConflictError({
				message: "Approver not found",
				conflictType: "personal_details_change",
			});
		try {
			await (
				await personalDetails()
			).decidePersonalDetailsRequest({
				organizationId: input.target.organizationId,
				actorUserId: String(actor.userId),
				requestId: input.target.entityId,
				decision: input.action,
				reason: input.reason,
			});
		} catch (error) {
			if (error instanceof PersonalDetailsRefusal)
				throw new ConflictError({
					message: error.message,
					conflictType: "personal_details_change",
				});
			throw error;
		}
	},
};
