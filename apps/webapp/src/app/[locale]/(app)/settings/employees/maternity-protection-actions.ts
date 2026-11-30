"use server";

import { Effect } from "effect";
import { z } from "zod";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import { loadEmployeeInOrganization } from "@/lib/statutory/employee-scope";
import { recordableMaternityWorkBanKinds } from "@/lib/statutory/maternity/protection-record-kinds";
import {
	listMaternityProtectionRecords,
	type MaternityProtectionRecordView,
	recordMaternityWorkBan,
	voidMaternityProtectionRecord,
} from "@/lib/statutory/maternity/protection-records";
import { withoutBoundValues } from "@/lib/statutory/maternity/value-free-failure";

// Maternity protection records (#2115, spec #2058). Org admins create, void and read an employee's
// records; the employee reads her own. Inputs are effective dates only: strict schemas refuse a
// note, a reason or any health detail. The records module audits each write in its transaction.

const uuidSchema = z.uuid("Invalid identifier");
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date");

export const listMaternityProtectionRecordsAction = organizationAction(
	{
		name: "maternityProtection.list",
		requires: "orgAdmin",
		schema: z.strictObject({ employeeId: uuidSchema }),
	},
	({ organizationId, input }) =>
		storeStep("maternityProtection.list", (db) =>
			withoutBoundValues("listMaternityProtectionRecords", async () => {
				const scope = { organizationId, employeeId: input.employeeId };
				// Another organization's employee is not found, not an empty list.
				await loadEmployeeInOrganization(db, scope);
				return listMaternityProtectionRecords(db, scope);
			}),
		),
);

export const recordMaternityWorkBanAction = organizationAction(
	{
		name: "maternityProtection.recordWorkBan",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: uuidSchema,
			banKind: z.enum(recordableMaternityWorkBanKinds),
			startsOn: isoDateSchema,
			endsOn: isoDateSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.recordWorkBan", (db) =>
			recordMaternityWorkBan(db, { organizationId, actorUserId: actor.userId, ...input }),
		),
);

export const voidMaternityProtectionRecordAction = organizationAction(
	{
		name: "maternityProtection.void",
		requires: "orgAdmin",
		schema: z.strictObject({ employeeId: uuidSchema, recordId: uuidSchema }),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.void", (db) =>
			voidMaternityProtectionRecord(db, {
				organizationId,
				actorUserId: actor.userId,
				...input,
			}),
		),
);

/** The signed-in employee's own records in the active organization; none without an employee. */
export const listOwnMaternityProtectionRecordsAction = organizationAction(
	{ name: "maternityProtection.listOwn", requires: "member", schema: noInput },
	({ actor, organizationId }) => {
		const employee = actor.employee;
		if (!employee) return Effect.succeed<MaternityProtectionRecordView[]>([]);
		return storeStep("maternityProtection.listOwn", (db) =>
			listMaternityProtectionRecords(db, { organizationId, employeeId: employee.id }),
		);
	},
);
