"use server";

import { z } from "zod";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { saveEmergencyContacts } from "@/lib/organization/emergency-contacts/emergency-contacts";
import { EmergencyContactsRefusal } from "@/lib/organization/emergency-contacts/types";

/**
 * Emergency contacts and the private phone number (#2110, spec #2107), from the
 * employee's own settings and the employee page. Any member may call it: the
 * emergency contacts module alone decides who changes whose (the employee and
 * org admins), so this action never widens or narrows it. Refusals carry only
 * their code (`EmergencyContactsRefusal`); the client words them.
 */

const contactSchema = z.object({
	name: z.string().max(500),
	relationship: z.string().max(500),
	phoneNumber: z.string().max(200),
});

/** Replaces the employee's emergency contacts and private phone number with the ones given. */
export const saveEmployeeEmergencyContacts = organizationAction(
	{
		name: "emergencyContacts.save",
		requires: "member",
		schema: z.object({
			employeeId: z.uuid({ message: "Choose an employee" }),
			// The module refuses a third contact with its own code; this only bounds the input.
			emergencyContacts: z.array(contactSchema).max(10),
			privatePhoneNumber: z.string().max(200).nullable().optional(),
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep(
			"emergencyContacts.save",
			(db) =>
				saveEmergencyContacts(
					{
						organizationId,
						actorUserId: actor.userId,
						employeeId: input.employeeId,
						emergencyContacts: input.emergencyContacts,
						privatePhoneNumber: input.privatePhoneNumber,
					},
					{ database: db },
				),
			{ refusal: EmergencyContactsRefusal },
		),
);
