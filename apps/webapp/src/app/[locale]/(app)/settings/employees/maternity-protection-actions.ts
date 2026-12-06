"use server";

import { Effect } from "effect";
import { z } from "zod";
import { NotFoundError } from "@/lib/effect/errors";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	listMaternityAuthorizations,
	recordMaternityAuthorization,
	voidMaternityAuthorization,
} from "@/lib/statutory/maternity/authorization-records";
import { loadEmployeeNamingNone } from "@/lib/statutory/maternity/employee-scope";
import {
	listEveningEndings,
	recordEveningEnding,
	withdrawEveningEnding,
} from "@/lib/statutory/maternity/evening-exception-endings";
import {
	MATERNITY_AUTHORITY_MAX_LENGTH,
	maternityEveningEndingKinds,
	maternityWillingnessEventKinds,
	maternityWorkBanKinds,
} from "@/lib/statutory/maternity/protection-record-kinds";
import {
	listMaternityProtectionRecords,
	type MaternityProtectionRecordView,
	recordMaternityLimitsPeriod,
	recordMaternityWorkBan,
	voidMaternityProtectionRecord,
} from "@/lib/statutory/maternity/protection-records";
import { withoutBoundValues } from "@/lib/statutory/maternity/value-free-failure";
import {
	attestWillingness,
	recordOwnWillingness,
} from "@/lib/statutory/maternity/willingness-events";

// Maternity protection records (#2115, spec #2058). Org admins create, void and read an employee's
// records; the employee reads her own. She declares and revokes her willingness to work in a waivable
// period herself, org admins attest it (#2116). Org admins record and withdraw the authority's decisions
// that end the evening exception (#2119), and its time-limited authorizations (#2121). Inputs are effective dates and times, and the authority's name, only: strict
// schemas refuse a note, a reason or any health detail. The modules audit each write in its
// transaction.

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
				await loadEmployeeNamingNone(db, scope);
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
			banKind: z.enum(maternityWorkBanKinds),
			startsOn: isoDateSchema,
			endsOn: isoDateSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.recordWorkBan", (db) =>
			recordMaternityWorkBan(db, { organizationId, actorUserId: actor.userId, ...input }),
		),
);

/** A period in which the working-time limits apply; both dates are required. */
export const recordMaternityLimitsPeriodAction = organizationAction(
	{
		name: "maternityProtection.recordLimitsPeriod",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: uuidSchema,
			startsOn: isoDateSchema,
			endsOn: isoDateSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.recordLimitsPeriod", (db) =>
			recordMaternityLimitsPeriod(db, { organizationId, actorUserId: actor.userId, ...input }),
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

/** The signed-in employee declares or revokes for her own waivable period, effective now. */
export const recordOwnWillingnessAction = organizationAction(
	{
		name: "maternityProtection.recordOwnWillingness",
		requires: "member",
		schema: z.strictObject({
			recordId: uuidSchema,
			eventKind: z.enum(maternityWillingnessEventKinds),
		}),
	},
	({ actor, organizationId, input }) => {
		const employee = actor.employee;
		if (!employee) {
			return Effect.fail(
				new NotFoundError({ message: "Record not found", entityType: "statutory_context" }),
			);
		}
		return storeStep("maternityProtection.recordOwnWillingness", (db) =>
			recordOwnWillingness(db, {
				organizationId,
				employeeId: employee.id,
				actorUserId: actor.userId,
				...input,
			}),
		);
	},
);

/** An org admin attests the employee's declaration or revocation; without a time, effective now. */
export const attestWillingnessAction = organizationAction(
	{
		name: "maternityProtection.attestWillingness",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: uuidSchema,
			recordId: uuidSchema,
			eventKind: z.enum(maternityWillingnessEventKinds),
			/** In the organization's timezone. */
			effectiveAt: z
				.strictObject({
					date: isoDateSchema,
					time: z.string().regex(/^\d{2}:\d{2}$/, "Expected HH:mm time"),
				})
				.optional(),
		}),
	},
	({ actor, organizationId, input: { effectiveAt, ...input } }) =>
		storeStep("maternityProtection.attestWillingness", (db) =>
			attestWillingness(db, {
				organizationId,
				actorUserId: actor.userId,
				...input,
				effectiveAt: effectiveAt ?? null,
			}),
		),
);

/** The refusals and provisional prohibitions that end the employee's evening exception. */
export const listEveningEndingsAction = organizationAction(
	{
		name: "maternityProtection.listEveningEndings",
		requires: "orgAdmin",
		schema: z.strictObject({ employeeId: uuidSchema }),
	},
	({ organizationId, input }) =>
		storeStep("maternityProtection.listEveningEndings", (db) =>
			listEveningEndings(db, { organizationId, employeeId: input.employeeId }),
		),
);

export const recordEveningEndingAction = organizationAction(
	{
		name: "maternityProtection.recordEveningEnding",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: uuidSchema,
			endingKind: z.enum(maternityEveningEndingKinds),
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.recordEveningEnding", (db) =>
			recordEveningEnding(db, { organizationId, actorUserId: actor.userId, ...input }),
		),
);

export const withdrawEveningEndingAction = organizationAction(
	{
		name: "maternityProtection.withdrawEveningEnding",
		requires: "orgAdmin",
		schema: z.strictObject({ employeeId: uuidSchema, endingId: uuidSchema }),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.withdrawEveningEnding", (db) =>
			withdrawEveningEnding(db, { organizationId, actorUserId: actor.userId, ...input }),
		),
);

/** The authority's authorizations for overtime or night work (#2121). */
export const listMaternityAuthorizationsAction = organizationAction(
	{
		name: "maternityProtection.listAuthorizations",
		requires: "orgAdmin",
		schema: z.strictObject({ employeeId: uuidSchema }),
	},
	({ organizationId, input }) =>
		storeStep("maternityProtection.listAuthorizations", (db) =>
			listMaternityAuthorizations(db, { organizationId, employeeId: input.employeeId }),
		),
);

export const recordMaternityAuthorizationAction = organizationAction(
	{
		name: "maternityProtection.recordAuthorization",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: uuidSchema,
			coversOvertime: z.boolean(),
			coversNightWork: z.boolean(),
			authority: z.string().max(MATERNITY_AUTHORITY_MAX_LENGTH),
			decidedOn: isoDateSchema,
			validFrom: isoDateSchema,
			validUntil: isoDateSchema,
		}),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.recordAuthorization", (db) =>
			recordMaternityAuthorization(db, { organizationId, actorUserId: actor.userId, ...input }),
		),
);

export const voidMaternityAuthorizationAction = organizationAction(
	{
		name: "maternityProtection.voidAuthorization",
		requires: "orgAdmin",
		schema: z.strictObject({ employeeId: uuidSchema, authorizationId: uuidSchema }),
	},
	({ actor, organizationId, input }) =>
		storeStep("maternityProtection.voidAuthorization", (db) =>
			voidMaternityAuthorization(db, { organizationId, actorUserId: actor.userId, ...input }),
		),
);
