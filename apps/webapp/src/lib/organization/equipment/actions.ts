"use server";

import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDefaultAppBaseUrl } from "@/lib/app-url";
import { requireActiveOrganizationActionActor } from "@/lib/auth/organization-action-authorization";
import { AuthorizationError, ValidationError } from "@/lib/effect/errors";
import { runServerActionSafe } from "@/lib/effect/result";
import { AuthService } from "@/lib/effect/services/auth.service";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { resolveEmployeeOrganizationAccess } from "@/lib/employee-lifecycle/access";
import { getTranslate } from "@/tolgee/server";
import { loadNamespaces, TolgeeBase } from "@/tolgee/shared";
import { withEquipmentAdministration } from "./access";
import {
	equipmentFiltersSchema,
	equipmentSetupDetailSchema,
} from "./contracts";
import {
	applyEquipmentChange,
	readEquipment,
	readEquipmentItem,
} from "./custody";
import { equipmentActor, surfaceAuthorization } from "./equipment-actor";
import { type EquipmentHandoutPdfLanguage, equipmentHandoutPrintSchema } from "./handout-contracts";
import { equipmentHandoutPdfDefaultText, equipmentHandoutPdfText } from "./handout-pdf-text";
import { readEquipmentHandout, renderEquipmentHandout } from "./handouts";
import { correctEquipmentItem } from "./item-correction";
import { equipmentLabelPrintSchema } from "./label-contracts";
import { labelRequestRefusal, readEquipmentLabels, renderEquipmentLabels } from "./labels";
import { withSetupPhotos } from "./photo-reads";
import { applyEquipmentOfficerChange, readEquipmentOfficers } from "./officers";
import {
	applyEquipmentSetupChange,
	readEquipmentSetup,
	readEquipmentSetupDetail,
} from "./setup";

const administrator = Effect.gen(function* () {
	const auth = yield* AuthService;
	const session = yield* auth.getSession();
	const organizationId = session.session.activeOrganizationId;
	const denied = () =>
		new AuthorizationError({
			message:
				"Equipment setup requires an accessible organization owner or admin.",
			resource: "equipment",
			action: "manage",
		});
	if (!organizationId) return yield* Effect.fail(denied());
	yield* requireActiveOrganizationActionActor({
		userId: session.user.id,
		organizationId,
		requiredRole: "admin",
		resource: "equipment",
		action: "manage",
		message:
			"Equipment setup requires an accessible organization owner or admin.",
	});
	const database = yield* DatabaseService;
	const access = yield* database.query("equipment.access", () =>
		resolveEmployeeOrganizationAccess(database.db, {
			organizationId,
			userId: session.user.id,
		}),
	);
	if (!access.allowed) return yield* Effect.fail(denied());
	return { organizationId, userId: session.user.id, session: session.session };
});

/** Every read resolves the actor and active organization on the server. Includes retained archived identities. */
export async function getEquipmentSetup() {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* administrator;
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.setup.read", () =>
					withEquipmentAdministration(database.db, actor, async (tx, access) =>
						withSetupPhotos(
							tx,
							actor.organizationId,
							access,
							await readEquipmentSetup(tx, actor.organizationId),
						),
					),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
		}),
	);
}

export async function changeEquipmentSetup<const Input>(input: Input) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* administrator;
			const database = yield* DatabaseService;
			const outcome = yield* database
				.query("equipment.setup.change", () =>
					applyEquipmentSetupChange(database.db, actor, input),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
			if (outcome.ok) revalidatePath("/settings/equipment");
			return outcome;
		}),
	);
}

export async function getEquipmentSetupDetail(input: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* administrator;
			const parsed = equipmentSetupDetailSchema.safeParse(input);
			if (!parsed.success)
				return yield* Effect.fail(
					new ValidationError({
						message: "Invalid equipment record reference.",
					}),
				);
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.setup.detail", () =>
					withEquipmentAdministration(database.db, actor, (tx) =>
						readEquipmentSetupDetail(tx, actor.organizationId, parsed.data),
					),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
		}),
	);
}

/**
 * Execute a handover or an equipment handout (`issue_handout`, #2174). Authorization
 * and employment are rechecked inside its transaction.
 */
export async function changeEquipment<const Input>(input: Input) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const database = yield* DatabaseService;
			const result = yield* database
				.query("equipment.change", () =>
					applyEquipmentChange(database.db, actor, input),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
			if (result.ok) {
				// Includes the employee and assignment pages below the overview.
				revalidatePath("/equipment", "layout");
				revalidatePath("/my-equipment");
				revalidatePath("/settings/employees", "layout");
				revalidatePath("/settings/equipment");
			}
			return result;
		}),
	);
}

/**
 * Correct an item's identifier, serial number and, while it was never issued, its
 * type (#2167). Missing authority over the item, another organization's or a
 * missing item, and equipment switched off are an `AuthorizationError`.
 */
export async function updateEquipmentItem(input: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const database = yield* DatabaseService;
			const result = yield* database
				.query("equipment.item.update", () => correctEquipmentItem(database.db, actor, input))
				.pipe(Effect.mapError(surfaceAuthorization));
			if (result.ok) {
				revalidatePath("/equipment", "layout");
				revalidatePath("/my-equipment");
				revalidatePath("/settings/employees", "layout");
				revalidatePath("/settings/equipment");
			}
			return result;
		}),
	);
}

export async function getEquipmentOverview(input: unknown = {}) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const parsed = equipmentFiltersSchema.safeParse(input);
			if (!parsed.success)
				return yield* Effect.fail(
					new ValidationError({ message: "Invalid equipment filters." }),
				);
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.overview", () =>
					readEquipment(database.db, actor, {
						kind: "overview",
						filters: parsed.data,
					}),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
		}),
	);
}

export async function getEmployeeEquipment(employeeId: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const parsed = z.uuid().safeParse(employeeId);
			if (!parsed.success)
				return yield* Effect.fail(
					new ValidationError({ message: "Invalid employee reference." }),
				);
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.employee", () =>
					readEquipment(database.db, actor, {
						kind: "employee",
						employeeId: parsed.data,
					}),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
		}),
	);
}

/**
 * One assignment with everything its page and forms need. It reuses the shared read
 * model, so another organization's, an out-of-scope or a missing assignment, and
 * equipment switched off, all come back as `AuthorizationError`.
 */
export async function getEquipmentAssignment(assignmentId: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const parsed = z.uuid().safeParse(assignmentId);
			if (!parsed.success)
				return yield* Effect.fail(
					new ValidationError({ message: "Invalid assignment reference." }),
				);
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.assignment", () =>
					readEquipment(database.db, actor, {
						kind: "assignment",
						assignmentId: parsed.data,
					}),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
		}),
	);
}

/**
 * One individually identified item's page (#2103), the target of its label.
 * Another organization's, an out-of-scope or a missing item, and equipment
 * switched off, come back as `AuthorizationError`; its current holder without
 * authority over it gets `{ kind: "holder" }` with their own assignment.
 */
export async function getEquipmentItem(itemId: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const parsed = z.uuid().safeParse(itemId);
			if (!parsed.success)
				return yield* Effect.fail(
					new ValidationError({ message: "Invalid item reference." }),
				);
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.item", () =>
					readEquipmentItem(database.db, actor, parsed.data),
				)
				.pipe(Effect.mapError(surfaceAuthorization));
		}),
	);
}

/**
 * Equipment labels of the selected items as a printable PDF (#2105). Refused as
 * `AuthorizationError` unless the reader's authority covers every item, and
 * while equipment tracking is off.
 */
export async function printEquipmentLabels(input: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const parsed = equipmentLabelPrintSchema.safeParse(input);
			if (!parsed.success) return yield* Effect.fail(labelRequestRefusal(parsed.error));
			const database = yield* DatabaseService;
			const labels = yield* database
				.query("equipment.labels", () =>
					readEquipmentLabels(database.db, actor, parsed.data.itemIds),
				)
				.pipe(Effect.mapError(surfaceAuthorization));
			const t = yield* Effect.promise(() => getTranslate());
			const printed = yield* Effect.promise(() =>
				renderEquipmentLabels(labels, parsed.data, {
					origin: getDefaultAppBaseUrl(),
					title: t("settings.equipment.labels.pdfTitle", "Equipment labels"),
				}),
			);
			if (printed instanceof ValidationError) return yield* Effect.fail(printed);
			return printed;
		}),
	);
}

/** The handout PDF's wording in `language`: the catalog's translation, else the static default. */
async function handoutPdfText(language: EquipmentHandoutPdfLanguage) {
	try {
		const staticData = await loadNamespaces(language, ["settings/generic"]);
		const tolgee = TolgeeBase().init({ language, staticData });
		await tolgee.run();
		return equipmentHandoutPdfText(language, (key, fallback) =>
			tolgee.t({ key, defaultValue: fallback }),
		);
	} catch {
		return equipmentHandoutPdfDefaultText(language);
	}
}

/**
 * One equipment handout as a printable receipt PDF (#2168), in German or English.
 * Refused as `AuthorizationError` unless the reader is an owner or admin, an
 * officer whose scope covers every retained line, or the handout's employee, and
 * while equipment tracking is off.
 */
export async function printEquipmentHandout(input: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const parsed = equipmentHandoutPrintSchema.safeParse(input);
			if (!parsed.success)
				return yield* Effect.fail(new ValidationError({ message: "Invalid handout print request." }));
			const database = yield* DatabaseService;
			const handout = yield* database
				.query("equipment.handout", () =>
					readEquipmentHandout(database.db, actor, parsed.data.handoutId),
				)
				.pipe(Effect.mapError(surfaceAuthorization));
			const text = yield* Effect.promise(() => handoutPdfText(parsed.data.language));
			const printed = yield* Effect.promise(() =>
				renderEquipmentHandout(handout, parsed.data.language, text),
			);
			if (printed instanceof ValidationError) return yield* Effect.fail(printed);
			return printed;
		}),
	);
}

export async function getMyEquipment() {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.personal", () =>
					readEquipment(database.db, actor, { kind: "personal" }),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
		}),
	);
}

export async function getEquipmentOfficerGrants() {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const database = yield* DatabaseService;
			return yield* database
				.query("equipment.officers.read", () =>
					readEquipmentOfficers(database.db, actor),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
		}),
	);
}

export async function changeEquipmentOfficerGrant(input: unknown) {
	return runServerActionSafe(
		Effect.gen(function* () {
			const actor = yield* equipmentActor;
			const database = yield* DatabaseService;
			const result = yield* database
				.query("equipment.officers.change", () =>
					applyEquipmentOfficerChange(database.db, actor, input),
				)
				.pipe(
					Effect.mapError((error) =>
						error.cause instanceof AuthorizationError ? error.cause : error,
					),
				);
			if (result.ok) {
				revalidatePath("/settings/equipment");
				revalidatePath("/equipment");
				revalidatePath("/", "layout");
			}
			return result;
		}),
	);
}
