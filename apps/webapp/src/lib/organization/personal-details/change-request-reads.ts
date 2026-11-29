import "server-only";

import { Temporal } from "temporal-polyfill";
import { db as applicationDatabase } from "@/db";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { isUuid } from "@/lib/validations/uuid";
import { resolvePersonalDetailsRight } from "./access";
import { loadBankAccountHistory } from "./bank-account-store";
import { ownEmployee, type PersonalDetailsRequestDependencies } from "./change-request-runtime";
import { loadChangeRequest, loadEmployeeChangeRequests } from "./change-request-store";
import { holdsHealthInsurance, loadHealthInsuranceHistory } from "./health-insurance-store";
import { loadHomeAddressHistory } from "./home-address-store";
import { entryInForce } from "./parts";
import type {
	BankAccountView,
	OwnPersonalDetailsRequest,
	PersonalDetailsRequestCard,
} from "./types";
import { type BankAccountValue, ibanLastFour } from "./validation";

/*
 * The read models of personal details change requests (#2072, #2073): the
 * employee's own list (My requests, their settings) and the deciders' inbox
 * cards. Neither changes a request.
 */

const OWN_REQUESTS_LIMIT = 50;

function ownView(value: BankAccountValue): BankAccountView {
	return { ...value, ibanLastFour: ibanLastFour(value.iban) };
}

/**
 * The employee's own requests, latest first, with the asked values in full;
 * health insurance values hidden while they are an External Contractor.
 */
export async function listOwnPersonalDetailsRequests(
	input: { organizationId: string; actorUserId: string },
	dependencies: PersonalDetailsRequestDependencies = {},
): Promise<OwnPersonalDetailsRequest[]> {
	const database = dependencies.database ?? applicationDatabase;
	const requester = await ownEmployee(database, input);
	const requests = await loadEmployeeChangeRequests(database, {
		organizationId: input.organizationId,
		employeeId: requester.id,
		limit: OWN_REQUESTS_LIMIT,
	});
	const holdsInsurance =
		requests.some((request) => request.part === "health_insurance") &&
		(await holdsHealthInsurance(database, {
			organizationId: input.organizationId,
			employeeId: requester.id,
		}));
	return requests.map((request) => {
		const fields = {
			id: request.id,
			status: request.status,
			validFrom: request.validFrom,
			reason: request.reason,
			decisionReason: request.decisionReason,
			selfApproved: request.selfApproved,
			submittedAt: instantFromDate(request.createdAt).toString(),
			decidedAt: request.decidedAt ? instantFromDate(request.decidedAt).toString() : null,
		};
		switch (request.part) {
			case "health_insurance":
				return {
					...fields,
					part: request.part,
					proposed: holdsInsurance ? request.proposed : null,
				};
			case "home_address":
				return { ...fields, part: request.part, proposed: request.proposed };
			case "bank_account":
				return { ...fields, part: request.part, proposed: ownView(request.proposed) };
		}
	});
}

function maskedView(value: BankAccountValue): BankAccountView {
	return { ...value, iban: null, ibanLastFour: ibanLastFour(value.iban) };
}

/**
 * The open requests among `requestIds` the viewer may decide, as the approval
 * inbox shows them: the part's value in force on the request's valid-from, the
 * one an approval would replace, next to the asked one, both IBANs masked; health insurance in full,
 * but neither value while the employee is an External Contractor (whose request
 * can then only be rejected); a home address in full. A request the viewer may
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
		const inForce = <Value>(history: { validFrom: string; value: Value | null }[]) =>
			entryInForce(history, Temporal.PlainDate.from(request.validFrom))?.value ?? null;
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
