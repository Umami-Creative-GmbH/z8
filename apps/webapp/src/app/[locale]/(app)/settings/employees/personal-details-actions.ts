"use server";

import { z } from "zod";
import { NotFoundError } from "@/lib/effect/errors";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	addChild,
	changePersonalDetails,
	correctChild,
	endPersonalDetails,
	readPersonalDetails,
	removeChild,
	requestChildChange,
	requestPersonalDetailsChange,
	withdrawPersonalDetailsRequest,
} from "@/lib/organization/personal-details/personal-details";
import type { ChildChanges } from "@/lib/organization/personal-details/child";
import { HEALTH_INSURANCE_KINDS } from "@/lib/organization/personal-details/health-insurance";
import {
	CHILD_REMOVAL_REASONS,
	PERSONAL_DETAILS_PARTS,
	PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH,
	PersonalDetailsRefusal,
	type PersonalDetailsView,
} from "@/lib/organization/personal-details/types";

/**
 * Personal details on the employee page (#2069, #2070, #2071, spec #2068; the home address
 * #2108 and children #2109, spec #2107). Any member may
 * call these: the personal details module alone decides who sees and changes an
 * employee's personal details, so these actions never widen or narrow it.
 * Refusals carry only their code (`PersonalDetailsRefusal`); the client words them.
 */

const employeeIdSchema = z.uuid({ message: "Choose an employee" });

/** A request's optional note, bounded as the module and the table bound it. */
const requestReasonSchema = z
	.string()
	.trim()
	.max(PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH)
	.nullable()
	.optional();

const bankAccountChangeSchema = z.object({
	employeeId: employeeIdSchema,
	validFrom: z.string().max(32),
	accountHolder: z.string().max(500),
	iban: z.string().max(200),
	bic: z.string().max(100).nullable().optional(),
});

/** The bank account a change or a request enters, as the module takes it. */
function bankAccountOf(
	input: Pick<z.infer<typeof bankAccountChangeSchema>, "accountHolder" | "iban" | "bic">,
) {
	return { accountHolder: input.accountHolder, iban: input.iban, bic: input.bic };
}

/** A decider records the employee's bank account from a valid-from day. */
export const changeEmployeeBankAccount = organizationAction(
	{
		name: "personalDetails.changeBankAccount",
		requires: "member",
		schema: bankAccountChangeSchema,
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.changeBankAccount",
			(db) =>
				changePersonalDetails(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						part: "bank_account",
						validFrom: input.validFrom,
						value: bankAccountOf(input),
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

const healthInsuranceChangeSchema = z.object({
	employeeId: employeeIdSchema,
	validFrom: z.string().max(32),
	kind: z.enum(HEALTH_INSURANCE_KINDS),
	betriebsnummer: z.string().max(32).nullable().optional(),
	insurerName: z.string().max(500).nullable().optional(),
});

/** The health insurance a change or a request enters, as the module takes it. */
function healthInsuranceOf(
	input: Pick<
		z.infer<typeof healthInsuranceChangeSchema>,
		"kind" | "betriebsnummer" | "insurerName"
	>,
) {
	return { kind: input.kind, betriebsnummer: input.betriebsnummer, insurerName: input.insurerName };
}

/**
 * A decider records the employee's health insurance from a valid-from day: a
 * statutory insurer picked from the list by Betriebsnummer, or a typed name.
 */
export const changeEmployeeHealthInsurance = organizationAction(
	{
		name: "personalDetails.changeHealthInsurance",
		requires: "member",
		schema: healthInsuranceChangeSchema,
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.changeHealthInsurance",
			(db) =>
				changePersonalDetails(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						part: "health_insurance",
						validFrom: input.validFrom,
						value: healthInsuranceOf(input),
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

const homeAddressChangeSchema = z.object({
	employeeId: employeeIdSchema,
	validFrom: z.string().max(32),
	street: z.string().max(500).nullable().optional(),
	additionalLine: z.string().max(500).nullable().optional(),
	postalCode: z.string().max(100),
	city: z.string().max(500),
	country: z.string().max(16),
});

/** The home address a change or a request enters, as the module takes it. */
function homeAddressOf(
	input: Pick<
		z.infer<typeof homeAddressChangeSchema>,
		"street" | "additionalLine" | "postalCode" | "city" | "country"
	>,
) {
	return {
		street: input.street,
		additionalLine: input.additionalLine,
		postalCode: input.postalCode,
		city: input.city,
		country: input.country,
	};
}

/** A decider records the employee's home address from a valid-from day (#2108): the whole address at once. */
export const changeEmployeeHomeAddress = organizationAction(
	{
		name: "personalDetails.changeHomeAddress",
		requires: "member",
		schema: homeAddressChangeSchema,
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.changeHomeAddress",
			(db) =>
				changePersonalDetails(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						part: "home_address",
						validFrom: input.validFrom,
						value: homeAddressOf(input),
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/** A decider ends a part of the employee's personal details from a day: none is on file from then on. */
export const endEmployeePersonalDetails = organizationAction(
	{
		name: "personalDetails.end",
		requires: "member",
		schema: z.object({
			employeeId: employeeIdSchema,
			part: z.enum(PERSONAL_DETAILS_PARTS),
			validFrom: z.string().max(32),
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.end",
			(db) =>
				endPersonalDetails(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						part: input.part,
						validFrom: input.validFrom,
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/** The employee's personal details with IBANs in full: a decider's "show". */
export const revealEmployeePersonalDetails = organizationAction(
	{
		name: "personalDetails.reveal",
		requires: "member",
		schema: z.object({ employeeId: employeeIdSchema }),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.reveal",
			async (db): Promise<PersonalDetailsView> => {
				const view = await readPersonalDetails(
					{ organizationId, actorUserId: actor.userId, employeeId: input.employeeId, reveal: true },
					{ database: db },
				);
				if (!view) {
					throw new NotFoundError({ message: "Employee not found", entityType: "employee" });
				}
				return view;
			},
			{ refusal: PersonalDetailsRefusal },
		),
);

/**
 * The employee asks for a change to their own bank account from today or later
 * (#2072): someone who may decide approves it as asked or rejects it.
 */
export const requestOwnBankAccountChange = organizationAction(
	{
		name: "personalDetails.requestBankAccountChange",
		requires: "member",
		schema: bankAccountChangeSchema.omit({ employeeId: true }).extend({
			reason: requestReasonSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.requestBankAccountChange",
			(db) =>
				requestPersonalDetailsChange(
					{
						organizationId,
						actorUserId: actor.userId,
						part: "bank_account",
						validFrom: input.validFrom,
						value: bankAccountOf(input),
						reason: input.reason,
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/**
 * The employee requests a change to their own health insurance from today or
 * later (#2073): an insurer still on the list, a typed statutory one, or a
 * private one. External Contractors have none to change.
 */
export const requestOwnHealthInsuranceChange = organizationAction(
	{
		name: "personalDetails.requestHealthInsuranceChange",
		requires: "member",
		schema: healthInsuranceChangeSchema.omit({ employeeId: true }).extend({
			reason: requestReasonSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.requestHealthInsuranceChange",
			(db) =>
				requestPersonalDetailsChange(
					{
						organizationId,
						actorUserId: actor.userId,
						part: "health_insurance",
						validFrom: input.validFrom,
						value: healthInsuranceOf(input),
						reason: input.reason,
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/**
 * The employee requests a change to their own home address from today or later
 * (#2108): a move changes the whole address from one day. External Contractors
 * may request one too.
 */
export const requestOwnHomeAddressChange = organizationAction(
	{
		name: "personalDetails.requestHomeAddressChange",
		requires: "member",
		schema: homeAddressChangeSchema.omit({ employeeId: true }).extend({
			reason: requestReasonSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.requestHomeAddressChange",
			(db) =>
				requestPersonalDetailsChange(
					{
						organizationId,
						actorUserId: actor.userId,
						part: "home_address",
						validFrom: input.validFrom,
						value: homeAddressOf(input),
						reason: input.reason,
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

const childSchema = z.object({
	firstName: z.string().max(500),
	lastName: z.string().max(500).nullable().optional(),
	dateOfBirth: z.string().max(32),
	gender: z.string().max(32).nullable().optional(),
});

/** A correction: only the fields it changes; those left out keep their recorded value. */
const childChangesSchema = childSchema.partial();

/** The child a change or a request enters, as the module takes it. */
function childOf(input: z.infer<typeof childSchema>) {
	return {
		firstName: input.firstName,
		lastName: input.lastName,
		dateOfBirth: input.dateOfBirth,
		gender: input.gender,
	};
}

/** The fields a correction enters, as the module takes them: none it left out. */
function childChangesOf(input: z.infer<typeof childChangesSchema>): ChildChanges {
	const changes: ChildChanges = {};
	if (input.firstName !== undefined) changes.firstName = input.firstName;
	if (input.lastName !== undefined) changes.lastName = input.lastName;
	if (input.dateOfBirth !== undefined) changes.dateOfBirth = input.dateOfBirth;
	if (input.gender !== undefined) changes.gender = input.gender;
	return changes;
}

/** A decider records a child of the employee (#2109). */
export const addEmployeeChild = organizationAction(
	{
		name: "personalDetails.addChild",
		requires: "member",
		schema: childSchema.extend({ employeeId: employeeIdSchema }),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.addChild",
			(db) =>
				addChild(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						value: childOf(input),
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/** A decider corrects one recorded child of the employee (#2109). */
export const correctEmployeeChild = organizationAction(
	{
		name: "personalDetails.correctChild",
		requires: "member",
		schema: childChangesSchema.extend({ employeeId: employeeIdSchema, childId: z.uuid() }),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.correctChild",
			(db) =>
				correctChild(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						childId: input.childId,
						changes: childChangesOf(input),
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/** A decider removes one recorded child of the employee, giving a reason (#2109). */
export const removeEmployeeChild = organizationAction(
	{
		name: "personalDetails.removeChild",
		requires: "member",
		schema: z.object({
			employeeId: employeeIdSchema,
			childId: z.uuid(),
			reason: z.enum(CHILD_REMOVAL_REASONS),
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.removeChild",
			(db) =>
				removeChild(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						childId: input.childId,
						reason: input.reason,
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/**
 * The employee requests one change to one of their own children (#2109): add
 * one, correct one or remove one with a reason. External Contractors have none.
 */
export const requestOwnChildChange = organizationAction(
	{
		name: "personalDetails.requestChildChange",
		requires: "member",
		schema: z.discriminatedUnion("action", [
			childSchema.extend({ action: z.literal("add"), reason: requestReasonSchema }),
			childChangesSchema.extend({
				action: z.literal("correct"),
				childId: z.uuid(),
				reason: requestReasonSchema,
			}),
			z.object({ action: z.literal("remove"), childId: z.uuid(), reason: requestReasonSchema }),
		]),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.requestChildChange",
			(db) =>
				requestChildChange(
					{
						organizationId,
						actorUserId: actor.userId,
						...(input.action === "remove"
							? { action: input.action, childId: input.childId, reason: input.reason ?? null }
							: input.action === "correct"
								? {
										action: input.action,
										childId: input.childId,
										changes: childChangesOf(input),
										reason: input.reason,
									}
								: { action: input.action, value: childOf(input), reason: input.reason }),
					},
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);

/** The employee withdraws their own open personal details change request. */
export const withdrawOwnPersonalDetailsRequest = organizationAction(
	{
		name: "personalDetails.withdrawRequest",
		requires: "member",
		schema: z.object({ requestId: z.uuid() }),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"personalDetails.withdrawRequest",
			(db) =>
				withdrawPersonalDetailsRequest(
					{ organizationId, actorUserId: actor.userId, requestId: input.requestId },
					{ database: db },
				),
			{ refusal: PersonalDetailsRefusal },
		),
);
