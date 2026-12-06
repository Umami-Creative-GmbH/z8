import "server-only";

import { Temporal } from "temporal-polyfill";
import { db as applicationDatabase } from "@/db";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { isUuid } from "@/lib/validations/uuid";
import { resolvePersonalDetailsRight } from "./access";
import { loadBankAccountHistory } from "./bank-account-store";
import { changedChildFields } from "./child";
import { holdsChildren, loadChild } from "./child-store";
import {
	type Database,
	ownEmployee,
	type PersonalDetailsRequestDependencies,
	type Transaction,
} from "./change-request-runtime";
import {
	type ChildChangeRequestValues,
	loadChangeRequest,
	loadEmployeeChangeRequests,
	type StoredChangeRequest,
} from "./change-request-store";
import { holdsHealthInsurance, loadHealthInsuranceHistory } from "./health-insurance-store";
import { loadHomeAddressHistory } from "./home-address-store";
import { entryInForce } from "./parts";
import {
	type BankAccountView,
	type OwnPersonalDetailsRequest,
	type PersonalDetailsChildRequestCard,
	type PersonalDetailsRequestCard,
	PersonalDetailsRefusal,
} from "./types";
import { type BankAccountValue, ibanLastFour } from "./validation";

/*
 * The read models of personal details change requests (#2072, #2073): the
 * employee's own list (My requests, their settings) and the deciders' inbox
 * cards. Neither changes a request.
 */

const OWN_REQUESTS_LIMIT = 50;

/**
 * The own-requests read changes nothing, so it also runs on a caller's
 * transaction (My Requests' source, #2235). Only this read's database is
 * widened; the commands keep the application database type.
 */
type OwnRequestsReadDependencies = Omit<PersonalDetailsRequestDependencies, "database"> & {
	database?: Database | Transaction;
};

function ownView(value: BankAccountValue): BankAccountView {
	return { ...value, ibanLastFour: ibanLastFour(value.iban) };
}

/**
 * The employee's own requests, latest first, with the asked values in full;
 * health insurance values and children, each with its request's reason and
 * decision reason, hidden while they are an External Contractor.
 */
export async function listOwnPersonalDetailsRequests(
	input: {
		organizationId: string;
		actorUserId: string;
		/** When given, refused unless it is the actor's own employee in the organization. */
		employeeId?: string;
	},
	dependencies: OwnRequestsReadDependencies = {},
): Promise<OwnPersonalDetailsRequest[]> {
	const database = dependencies.database ?? applicationDatabase;
	const requester = await ownEmployee(database, input);
	if (input.employeeId !== undefined && requester.id !== input.employeeId) {
		throw new PersonalDetailsRefusal("not_found", "Employee not found");
	}
	const requests = await loadEmployeeChangeRequests(database, {
		organizationId: input.organizationId,
		employeeId: requester.id,
		limit: OWN_REQUESTS_LIMIT,
	});
	const scope = { organizationId: input.organizationId, employeeId: requester.id };
	// External Contractors hold no health insurance and no children: the same rule.
	const notContractor =
		requests.some((request) => request.part === "health_insurance" || request.part === "child") &&
		(await holdsHealthInsurance(database, scope));
	return requests.map((request): OwnPersonalDetailsRequest => {
		const fields = {
			id: request.id,
			status: request.status,
			reason: request.reason,
			decisionReason: request.decisionReason,
			selfApproved: request.selfApproved,
			submittedAt: instantFromDate(request.createdAt).toString(),
			decidedAt: request.decidedAt ? instantFromDate(request.decidedAt).toString() : null,
		};
		// Their note or removal reason, and the decider's reason, may name the child
		// or the insurer: hidden with the values.
		const hiddenNotes = {
			reason: notContractor ? request.reason : null,
			decisionReason: notContractor ? request.decisionReason : null,
		};
		switch (request.part) {
			case "child":
				return {
					...fields,
					...hiddenNotes,
					part: request.part,
					validFrom: null,
					action: request.childAction,
					childId: request.childId,
					child: notContractor ? request.original : null,
					proposed: notContractor ? request.proposed : null,
					externalContractor: !notContractor,
				};
			case "health_insurance":
				return {
					...fields,
					...hiddenNotes,
					part: request.part,
					validFrom: request.validFrom,
					proposed: notContractor ? request.proposed : null,
				};
			case "home_address":
				return {
					...fields,
					part: request.part,
					validFrom: request.validFrom,
					proposed: request.proposed,
				};
			case "bank_account":
				return {
					...fields,
					part: request.part,
					validFrom: request.validFrom,
					proposed: ownView(request.proposed),
				};
		}
	});
}

/** The child card of an open child request: before and after, as approving it would apply. */
async function childCard(
	database: Pick<NonNullable<PersonalDetailsRequestDependencies["database"]>, "select">,
	request: StoredChangeRequest & ChildChangeRequestValues,
): Promise<PersonalDetailsChildRequestCard> {
	const scope = { organizationId: request.organizationId, employeeId: request.employeeId };
	const fields = {
		part: "child" as const,
		validFrom: null,
		action: request.childAction,
		childId: request.childId,
	};
	if (!(await holdsChildren(database, scope))) {
		return {
			...fields,
			current: null,
			proposed: null,
			childRemoved: false,
			externalContractor: true,
		};
	}
	if (request.childAction === "add") {
		return {
			...fields,
			current: null,
			proposed: request.proposed,
			childRemoved: false,
			externalContractor: false,
		};
	}
	const recorded = await loadChild(database, { ...scope, childId: request.childId });
	const current = recorded
		? {
				firstName: recorded.firstName,
				lastName: recorded.lastName,
				dateOfBirth: recorded.dateOfBirth,
				gender: recorded.gender,
			}
		: request.original;
	const proposed =
		request.childAction === "remove"
			? null
			: recorded
				? { ...current, ...changedChildFields(request.original, request.proposed) }
				: request.proposed;
	return {
		...fields,
		current,
		proposed,
		childRemoved: recorded === null,
		externalContractor: false,
	};
}

function maskedView(value: BankAccountValue): BankAccountView {
	return { ...value, iban: null, ibanLastFour: ibanLastFour(value.iban) };
}

/**
 * The open requests among `requestIds` the viewer may decide, as the approval
 * inbox shows them: the part's value in force on the request's valid-from, the
 * one an approval would replace, next to the asked one, both IBANs masked; health insurance in full,
 * but neither value nor the employee's note while the employee is an External
 * Contractor (whose request can then only be rejected); a home address in full. A request the viewer may
 * not decide now (their payroll access no longer covers the employee) is left
 * out, even while an assignment of theirs is still pending. A null viewer is the
 * inbox's decision discovery, which finds an assignment's target and shows its
 * card to no one: the decision checks the actor's right itself.
 */
export async function loadPersonalDetailsRequestCards(
	input: { organizationId: string; viewerUserId: string | null; requestIds: readonly string[] },
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<PersonalDetailsRequestCard[]> {
	const database = dependencies.database ?? applicationDatabase;
	const ids = [...new Set(input.requestIds)].filter(isUuid);
	if (ids.length === 0) return [];
	const cards: PersonalDetailsRequestCard[] = [];
	for (const id of ids) {
		const request = await loadChangeRequest(database, { organizationId: input.organizationId, id });
		if (request?.status !== "open") continue;
		if (input.viewerUserId !== null) {
			const right = await resolvePersonalDetailsRight(database, {
				organizationId: input.organizationId,
				actorUserId: input.viewerUserId,
				employeeId: request.employeeId,
			});
			if (right.kind !== "decider") continue;
		}
		const scope = { organizationId: input.organizationId, employeeId: request.employeeId };
		if (request.part === "child") {
			const card = await childCard(database, request);
			cards.push({
				id: request.id,
				employeeId: request.employeeId,
				// The employee's note or removal reason may name the child: hidden with its values.
				reason: card.externalContractor ? null : request.reason,
				...card,
			});
			continue;
		}
		const day = Temporal.PlainDate.from(request.validFrom);
		const inForce = <Value>(history: { validFrom: string; value: Value | null }[]) =>
			entryInForce(history, day)?.value ?? null;
		const fields = {
			id: request.id,
			employeeId: request.employeeId,
			validFrom: request.validFrom,
			reason: request.reason,
		};
		if (request.part === "health_insurance") {
			cards.push(
				(await holdsHealthInsurance(database, scope))
					? {
							...fields,
							part: request.part,
							externalContractor: false,
							current: inForce(await loadHealthInsuranceHistory(database, scope)),
							proposed: request.proposed,
						}
					: {
							...fields,
							part: request.part,
							// The employee's note may name the insurer: hidden with its values.
							reason: null,
							externalContractor: true,
							current: null,
							proposed: null,
						},
			);
			continue;
		}
		if (request.part === "home_address") {
			cards.push({
				...fields,
				part: request.part,
				current: inForce(await loadHomeAddressHistory(database, scope)),
				proposed: request.proposed,
			});
			continue;
		}
		const current = inForce(await loadBankAccountHistory(database, scope));
		cards.push({
			...fields,
			part: request.part,
			current: current ? maskedView(current) : null,
			proposed: maskedView(request.proposed),
		});
	}
	return cards;
}
