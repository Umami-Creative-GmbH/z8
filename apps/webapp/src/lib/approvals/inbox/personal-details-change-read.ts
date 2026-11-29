import { type SQL, sql } from "drizzle-orm";
import { db } from "@/db";
import { dateFromInstant, systemClock } from "@/lib/datetime/temporal-core";
import { decidesPersonalDetailsSql } from "@/lib/organization/personal-details/access";
import { childDisplayName } from "@/lib/organization/personal-details/child";
import { homeAddressLine } from "@/lib/organization/personal-details/home-address";
import { ConflictError, NotFoundError } from "@/lib/effect/errors";
import type {
	BankAccountView,
	ChildValue,
	HealthInsuranceView,
	HomeAddressView,
	PersonalDetailsChildRequestCard,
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
 * Personal details change requests in the approval inbox (#2072): a request
 * reaches whoever the personal details module lets decide it now
 * (`decidesPersonalDetailsSql`, in the query, so pages and counts hold only
 * those), never the requester, whether or not they hold one of its assignments:
 * assignees fixed at submission may since have lost the right, and others
 * gained it. Each such viewer sees the request once, as one of its pending
 * assignments (their own when they hold one); deciding it moves that assignment
 * to them first (`decidePersonalDetailsRequest`). No manager of approvals,
 * eligible approver or covering deputy sees them otherwise. The module supplies
 * the card: the value in force on its valid-from next to the asked one, IBANs masked,
 * health insurance in full (none while the employee is an External Contractor),
 * a home address in full.
 */

async function personalDetails() {
	return import("@/lib/organization/personal-details/personal-details");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Who views: an employee by id, or the inbox's decision discovery (every
 * approver, named assignments), which only finds an assignment's target; the
 * decision checks the actor's right itself. Anything else sees nothing.
 */
function viewerOf(input: CanonicalInboxLoadInput): "viewer" | "discovery" | "none" {
	if (UUID.test(input.approverId)) return "viewer";
	const discovery =
		input.includeAllApprovers === true &&
		(input.assignmentId !== undefined || (input.assignmentIds?.length ?? 0) > 0);
	return discovery ? "discovery" : "none";
}

/**
 * A viewer's rows: requests they decide now, not their own, each once through
 * one pending assignment of its stage: the viewer's own, else preferably one
 * whose holder no longer decides (the one a decision would move first).
 */
function viewerVisibility(organizationId: string): SQL {
	const holderDecides = decidesPersonalDetailsSql({
		organizationId,
		deciderUserId: sql`holder.user_id`,
		employeeId: sql`requester.id`,
	});
	return sql`workflow.requester_employee_id <> viewer.id
		and ${decidesPersonalDetailsSql({
			organizationId,
			deciderUserId: sql`viewer.user_id`,
			employeeId: sql`requester.id`,
		})}
		and assignment.id = (
			select pick.id
			from approval_stage_assignment pick
			join employee holder on holder.id = pick.approver_employee_id and holder.organization_id = pick.organization_id
			where pick.organization_id = projection.organization_id and pick.workflow_id = workflow.id
				and pick.stage_id = stage.id and pick.status = 'pending'
			order by (pick.approver_employee_id = viewer.id) desc, ${holderDecides} asc, pick.id
			limit 1
		)`;
}

function candidateQuery(input: CanonicalInboxLoadInput, now: Date, limited: boolean) {
	const viewer = viewerOf(input);
	const viewerJoin =
		viewer === "viewer"
			? sql`join employee viewer on viewer.id = ${input.approverId}::uuid and viewer.organization_id = projection.organization_id`
			: sql``;
	const viewerColumns =
		viewer === "viewer"
			? sql`viewer.id as "viewerId", viewer.user_id as "viewerUserId"`
			: sql`null::uuid as "viewerId", null::text as "viewerUserId"`;
	const visibility =
		viewer === "viewer"
			? viewerVisibility(input.organizationId)
			: viewer === "discovery"
				? sql`true`
				: sql`false`;
	return sql`select assignment.id as "assignmentId", assignment.approver_employee_id as "approverId",
			${viewerColumns}, workflow.id as "workflowId",
			workflow.organization_id as "organizationId", workflow.requester_employee_id as "requesterId",
			workflow.submitted_at as "submittedAt", workflow.source_id as "requestId",
			stage.label as "stageLabel", stage.stage_order as "stageOrder", requester.team_id as "teamId",
			requester_user.name as "userName", requester_user.email as "userEmail",
			requester_user.image as "userImage"
		from approval_inbox_projection projection
		join approval_workflow workflow on workflow.id = projection.workflow_id and workflow.organization_id = projection.organization_id
		join approval_workflow_stage stage on stage.id = projection.active_stage_id and stage.workflow_id = workflow.id and stage.organization_id = projection.organization_id
		join approval_stage_assignment assignment on assignment.stage_id = stage.id and assignment.workflow_id = workflow.id and assignment.organization_id = projection.organization_id
		join employee requester on requester.id = workflow.requester_employee_id and requester.organization_id = projection.organization_id
		join "user" requester_user on requester_user.id = requester.user_id
		${viewerJoin}
		where projection.organization_id = ${input.organizationId}
			and projection.source_type = 'personal_details_change_request'
			and workflow.source_type = 'personal_details_change_request'
			and workflow.workflow_type = 'personal_details_change'
			and projection.status = 'pending' and workflow.status = 'pending'
			and stage.status = 'pending' and assignment.status = 'pending'
			and workflow.current_stage_order = stage.stage_order
			and ${visibility}
			${canonicalInboxFilters(input.filters, now)} ${canonicalInboxTarget(input)}
			${limited ? canonicalInboxCursor(input.cursor, now) : sql``}
		order by ${canonicalInboxOrder(now)}
		${limited ? sql`limit ${canonicalInboxLimit(input)}` : sql``}`;
}

/** How many requests the viewer may decide now: the same rows, before any page. */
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

const HEALTH_INSURANCE_COPY = {
	title: {
		key: "approvals:approvals.personalDetailsChange.healthInsurance.title",
		fallback: "Health insurance change",
	},
	none: {
		key: "approvals:approvals.personalDetailsChange.healthInsurance.none",
		fallback: "No health insurance on file",
	},
	externalContractor: {
		key: "approvals:approvals.personalDetailsChange.healthInsurance.externalContractor",
		fallback:
			"Now an External Contractor, who has no health insurance: this request can only be rejected",
	},
	kind: {
		key: "approvals:approvals.personalDetailsChange.healthInsurance.kind",
		fallback: "Insurance",
	},
	statutory: {
		key: "approvals:approvals.personalDetailsChange.healthInsurance.statutory",
		fallback: "Statutory",
	},
	private: {
		key: "approvals:approvals.personalDetailsChange.healthInsurance.private",
		fallback: "Private",
	},
	betriebsnummer: {
		key: "approvals:approvals.personalDetailsChange.healthInsurance.betriebsnummer",
		fallback: "Betriebsnummer",
	},
} satisfies Record<string, ApprovalInboxLocalizedText>;

const HOME_ADDRESS_COPY = {
	title: {
		key: "approvals:approvals.personalDetailsChange.homeAddress.title",
		fallback: "Home address change",
	},
	none: {
		key: "approvals:approvals.personalDetailsChange.homeAddress.none",
		fallback: "No home address on file",
	},
	street: {
		key: "approvals:approvals.personalDetailsChange.homeAddress.street",
		fallback: "Street and house number",
	},
	additionalLine: {
		key: "approvals:approvals.personalDetailsChange.homeAddress.additionalLine",
		fallback: "Additional line",
	},
	postalCode: {
		key: "approvals:approvals.personalDetailsChange.homeAddress.postalCode",
		fallback: "Postal code",
	},
	city: {
		key: "approvals:approvals.personalDetailsChange.homeAddress.city",
		fallback: "City",
	},
	country: {
		key: "approvals:approvals.personalDetailsChange.homeAddress.country",
		fallback: "Country",
	},
} satisfies Record<string, ApprovalInboxLocalizedText>;

const CHILD_COPY = {
	add: {
		key: "approvals:approvals.personalDetailsChange.child.addTitle",
		fallback: "Add a child",
	},
	correct: {
		key: "approvals:approvals.personalDetailsChange.child.correctTitle",
		fallback: "Correct a child",
	},
	remove: {
		key: "approvals:approvals.personalDetailsChange.child.removeTitle",
		fallback: "Remove a child",
	},
	child: { key: "approvals:approvals.personalDetailsChange.child.child", fallback: "Child" },
	before: { key: "approvals:approvals.personalDetailsChange.child.before", fallback: "Before" },
	after: { key: "approvals:approvals.personalDetailsChange.child.after", fallback: "After" },
	firstName: {
		key: "approvals:approvals.personalDetailsChange.child.firstName",
		fallback: "First name",
	},
	lastName: {
		key: "approvals:approvals.personalDetailsChange.child.lastName",
		fallback: "Last name",
	},
	dateOfBirth: {
		key: "approvals:approvals.personalDetailsChange.child.dateOfBirth",
		fallback: "Date of birth",
	},
	gender: { key: "approvals:approvals.personalDetailsChange.child.gender", fallback: "Gender" },
	male: { key: "approvals:approvals.personalDetailsChange.child.male", fallback: "Male" },
	female: { key: "approvals:approvals.personalDetailsChange.child.female", fallback: "Female" },
	other: { key: "approvals:approvals.personalDetailsChange.child.other", fallback: "Other" },
	reason: {
		key: "approvals:approvals.personalDetailsChange.child.reason",
		fallback: "Employee's reason",
	},
	removed: {
		key: "approvals:approvals.personalDetailsChange.child.removed",
		fallback: "This child was removed since the request was made: it can only be rejected",
	},
	externalContractor: {
		key: "approvals:approvals.personalDetailsChange.child.externalContractor",
		fallback:
			"Now an External Contractor, who has no children on file: this request can only be rejected",
	},
} satisfies Record<string, ApprovalInboxLocalizedText>;

/**
 * A child in one line: first and last name, with the date of birth as a
 * calendar day in the reader's language. The English text (`.fallback`) writes
 * the day as recorded, as the card's other English texts do.
 */
const childLine = (value: ChildValue): ApprovalInboxLocalizedText => ({
	key: "approvals:approvals.personalDetailsChange.child.line",
	fallback: "{name} · {dateOfBirth}",
	params: {
		name: childDisplayName(value),
		dateOfBirth: { kind: "plain_date", date: value.dateOfBirth },
	},
});

/** The English one-line text of a child, for the summary's plain `detail`. */
const childLineText = (value: ChildValue) => `${childDisplayName(value)} · ${value.dateOfBirth}`;

function childRows(
	heading: ApprovalInboxLocalizedText,
	child: ChildValue,
): Extract<ApprovalInboxDetailSection, { type: "key_value" }>["rows"] {
	return [
		{ label: heading, value: childLine(child) },
		{ label: CHILD_COPY.firstName, value: child.firstName },
		{ label: CHILD_COPY.lastName, value: child.lastName ?? "—" },
		{
			label: CHILD_COPY.dateOfBirth,
			value: { kind: "plain_date", date: child.dateOfBirth },
		},
		{ label: CHILD_COPY.gender, value: child.gender ? CHILD_COPY[child.gender] : "—" },
	];
}

/** A child request's card: the action, then the asked child, before and after, or the child removed. */
function childPresentation(card: PersonalDetailsChildRequestCard) {
	const title = CHILD_COPY[card.action];
	if (card.externalContractor) {
		const hidden = CHILD_COPY.externalContractor;
		return {
			title,
			detail: hidden.fallback,
			current: "—",
			requested: hidden,
			rows: [{ label: COPY.requested, value: hidden }],
		};
	}
	const removed = card.childRemoved ? [{ label: CHILD_COPY.child, value: CHILD_COPY.removed }] : [];
	if (card.action === "add" && card.proposed) {
		return {
			title,
			detail: `— → ${childLineText(card.proposed)}`,
			current: "—",
			requested: childLine(card.proposed),
			rows: childRows(COPY.requested, card.proposed),
		};
	}
	if (card.action === "correct" && card.current && card.proposed) {
		return {
			title,
			detail: `${childLineText(card.current)} → ${childLineText(card.proposed)}`,
			current: childLine(card.current),
			requested: childLine(card.proposed),
			rows: [
				...removed,
				...childRows(CHILD_COPY.before, card.current),
				...childRows(CHILD_COPY.after, card.proposed),
			],
		};
	}
	const child = card.current;
	return {
		title,
		detail: child ? `${childLineText(child)} → —` : "—",
		current: child ? childLine(child) : "—",
		requested: "—",
		rows: [...removed, ...(child ? childRows(CHILD_COPY.child, child) : [])],
	};
}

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

/** An insurer in one line: its name, with the Betriebsnummer of a picked statutory insurer. */
const insurer = (value: HealthInsuranceView) =>
	value.betriebsnummer ? `${value.insurerName} · ${value.betriebsnummer}` : value.insurerName;

function insuranceRows(
	heading: ApprovalInboxLocalizedText,
	insurance: HealthInsuranceView | null,
): Extract<ApprovalInboxDetailSection, { type: "key_value" }>["rows"] {
	if (!insurance) return [{ label: heading, value: HEALTH_INSURANCE_COPY.none }];
	return [
		{ label: heading, value: insurance.insurerName },
		{ label: HEALTH_INSURANCE_COPY.kind, value: HEALTH_INSURANCE_COPY[insurance.kind] },
		{ label: HEALTH_INSURANCE_COPY.betriebsnummer, value: insurance.betriebsnummer ?? "—" },
	];
}

function addressRows(
	heading: ApprovalInboxLocalizedText,
	address: HomeAddressView | null,
): Extract<ApprovalInboxDetailSection, { type: "key_value" }>["rows"] {
	if (!address) return [{ label: heading, value: HOME_ADDRESS_COPY.none }];
	return [
		{ label: heading, value: homeAddressLine(address) },
		{ label: HOME_ADDRESS_COPY.street, value: address.street ?? "—" },
		{ label: HOME_ADDRESS_COPY.additionalLine, value: address.additionalLine ?? "—" },
		{ label: HOME_ADDRESS_COPY.postalCode, value: address.postalCode },
		{ label: HOME_ADDRESS_COPY.city, value: address.city },
		{ label: HOME_ADDRESS_COPY.country, value: address.country },
	];
}

/** The card's title, one-line change and detail rows, by part. */
function presentation(card: PersonalDetailsRequestCard): {
	title: ApprovalInboxLocalizedText;
	detail: string;
	current: string | ApprovalInboxLocalizedText;
	requested: string | ApprovalInboxLocalizedText;
	rows: Extract<ApprovalInboxDetailSection, { type: "key_value" }>["rows"];
} {
	if (card.part === "child") return childPresentation(card);
	if (card.part === "health_insurance" && card.externalContractor) {
		// Their health insurance is hidden, the asked insurer too: the card says why.
		const hidden = HEALTH_INSURANCE_COPY.externalContractor;
		return {
			title: HEALTH_INSURANCE_COPY.title,
			detail: `— → ${hidden.fallback}`,
			current: "—",
			requested: hidden,
			rows: [{ label: COPY.requested, value: hidden }],
		};
	}
	if (card.part === "health_insurance") {
		return {
			title: HEALTH_INSURANCE_COPY.title,
			detail: `${card.current ? insurer(card.current) : "—"} → ${insurer(card.proposed)}`,
			current: card.current ? insurer(card.current) : HEALTH_INSURANCE_COPY.none,
			requested: insurer(card.proposed),
			rows: [
				...insuranceRows(COPY.current, card.current),
				...insuranceRows(COPY.requested, card.proposed),
			],
		};
	}
	if (card.part === "home_address") {
		return {
			title: HOME_ADDRESS_COPY.title,
			detail: `${card.current ? homeAddressLine(card.current) : "—"} → ${homeAddressLine(card.proposed)}`,
			current: card.current ? homeAddressLine(card.current) : HOME_ADDRESS_COPY.none,
			requested: homeAddressLine(card.proposed),
			rows: [
				...addressRows(COPY.current, card.current),
				...addressRows(COPY.requested, card.proposed),
			],
		};
	}
	return {
		title: COPY.title,
		detail: `${masked(card.current?.ibanLastFour ?? "—")} → ${masked(card.proposed.ibanLastFour)}`,
		current: card.current ? masked(card.current.ibanLastFour) : COPY.none,
		requested: masked(card.proposed.ibanLastFour),
		rows: [
			...accountRows(COPY.current, card.current),
			...accountRows(COPY.requested, card.proposed),
		],
	};
}

function toApproval(
	row: Record<string, unknown>,
	card: PersonalDetailsRequestCard,
	now: Date,
): CanonicalInboxApproval {
	const submittedAt = decodeApprovalDatabaseTimestamptz(row.submittedAt);
	const capabilities = {
		// A contractor's health insurance or child request, and a correction or removal
		// of a child removed since, can only be rejected; the approval itself refuses
		// one that changed after this card was read.
		canApprove: !(
			((card.part === "health_insurance" || card.part === "child") && card.externalContractor) ||
			(card.part === "child" && card.childRemoved)
		),
		canReject: true,
		canBulkApprove: false,
		requiresRejectReason: true,
	};
	const validFrom =
		card.validFrom === null ? null : { kind: "plain_date" as const, date: card.validFrom };
	const shown = presentation(card);
	const subtitle = validFrom
		? {
				fallback: `From ${validFrom.date}`,
				localized: { ...COPY.subtitle, params: { validFrom } },
			}
		: { fallback: shown.title.fallback, localized: shown.title };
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
			title: shown.title.fallback,
			subtitle: subtitle.fallback,
			detail: shown.detail,
			badge: null,
			stage: { name: String(row.stageLabel), order: Number(row.stageOrder) },
			localized: {
				title: shown.title,
				subtitle: subtitle.localized,
				detail: {
					key: "approvals:approvals.personalDetailsChange.detail",
					fallback: "{current} → {requested}",
					params: { current: shown.current, requested: shown.requested },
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
			title: shown.title,
			rows: [
				...(validFrom ? [{ label: COPY.validFrom, value: validFrom }] : []),
				...shown.rows,
				...(card.reason
					? [
							{
								// A removal's reason is required; elsewhere it is the employee's optional note.
								label:
									card.part === "child" && card.action === "remove" ? CHILD_COPY.reason : COPY.note,
								value: card.reason,
							},
						]
					: []),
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
			// The viewer decides it (their assignment once they do); discovery names its holder.
			approverId: String(row.viewerId ?? row.approverId),
			requesterEmployeeId: item.requester.id,
			status: "pending",
			workflowKind: "personal_details_change",
		},
	};
}

/**
 * The rows with the card the module gives their viewer; rows it refuses are left
 * out. The decision discovery has no viewer: its cards are shown to no one.
 */
async function withCards(
	input: CanonicalInboxCountInput,
	rows: Record<string, unknown>[],
	now: Date,
): Promise<CanonicalInboxApproval[]> {
	const details = await personalDetails();
	const viewerOf = (row: Record<string, unknown>) =>
		typeof row.viewerUserId === "string" ? row.viewerUserId : null;
	const cards = new Map<string, PersonalDetailsRequestCard>();
	for (const viewerUserId of new Set(rows.map(viewerOf))) {
		const own = rows.filter((row) => viewerOf(row) === viewerUserId);
		for (const card of await details.loadPersonalDetailsRequestCards({
			organizationId: input.organizationId,
			viewerUserId,
			requestIds: own.map((row) => String(row.requestId)),
		})) {
			cards.set(`${viewerUserId}:${card.id}`, card);
		}
	}
	return rows.flatMap((row) => {
		const card = cards.get(`${viewerOf(row)}:${String(row.requestId)}`);
		return card ? [toApproval(row, card, now)] : [];
	});
}

export const personalDetailsChangeInboxRead: CanonicalInboxRead = {
	type: "personal_details_change_request",
	workflowTypes: ["personal_details_change"],
	decidesByCurrentRight: true,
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
			// Someone the rule does not let decide this request is answered as an unknown id: the
			// inbox opens to anyone deciding some request (#2072), never telling them of others.
			if (
				error instanceof PersonalDetailsRefusal &&
				(error.code === "not_found" || error.code === "not_allowed")
			)
				throw new NotFoundError({
					message: "Approval not found",
					entityType: "approval_request",
					entityId: input.target.id,
				});
			if (error instanceof PersonalDetailsRefusal)
				throw new ConflictError({
					message: error.message,
					conflictType: "personal_details_change",
				});
			throw error;
		}
	},
};
