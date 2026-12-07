"use server";

import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import * as z from "zod";
import { auditedTransaction } from "@/lib/audit/audited-transaction";
import { AuditAction } from "@/lib/audit-logger";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { shareLifecycleOrganization } from "@/lib/employee-lifecycle/locks";
import { noInput, organizationAction } from "@/lib/organization-action/organization-action";
import type { NormalizedProjectTemplateInput } from "@/lib/projects/project-template-model";
import {
	deleteProjectTemplateRow,
	getProjectTemplate,
	listProjectTemplates,
	writeProjectTemplate,
} from "@/lib/projects/project-templates";
import {
	auditTemplate,
	keepTypedTemplateError,
	normalizedTemplateInput,
	projectTemplateInputSchema,
	templateEmployeeIds,
	templateNotFound,
} from "./project-template-access";

/**
 * Project template management (#878). Templates live under the project
 * settings and are managed by org owners and admins only (settings access
 * `orgAdmin`); everyone else is refused here on the server. Every action runs
 * in the session's active organization.
 */

const templateId = z.string().min(1, "Template is required");

function readTemplate(organizationId: string, templateId: string, queryName: string) {
	return Effect.gen(function* () {
		const dbService = yield* DatabaseService;
		const template = yield* dbService.query(queryName, () =>
			getProjectTemplate({ organizationId, templateId }),
		);
		return template ?? (yield* Effect.fail(templateNotFound(templateId)));
	});
}

function auditedContents(values: NormalizedProjectTemplateInput) {
	const { tasks, ...rest } = values;
	return { ...rest, taskNames: tasks.map((task) => task.name) };
}

/** The organization's project templates, by name. */
export const getProjectTemplates = organizationAction(
	{ name: "projectTemplate.list", requires: "orgAdmin", schema: noInput },
	({ organizationId }) =>
		Effect.gen(function* () {
			const dbService = yield* DatabaseService;
			return yield* dbService.query("projectTemplate.list", () =>
				listProjectTemplates({ organizationId }),
			);
		}),
);

/** One template with its tasks, managers and assignments, for the template editor. */
export const getProjectTemplateDetails = organizationAction(
	{ name: "projectTemplate.get", requires: "orgAdmin", schema: templateId },
	({ organizationId, input }) => readTemplate(organizationId, input, "projectTemplate.get"),
);

/** Creates a template; a former employee cannot become its manager or assignee. */
export const createProjectTemplate = organizationAction(
	{
		name: "projectTemplate.create",
		requires: "orgAdmin",
		schema: projectTemplateInputSchema,
		addsEmployees: templateEmployeeIds,
	},
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const values = yield* normalizedTemplateInput(input);
			const dbService = yield* DatabaseService;
			const created = yield* dbService
				.query("projectTemplate.create", () =>
					auditedTransaction(dbService.db, async (tx, audit) => {
						const scope = { organizationId, userId: actor.userId };
						const template = await writeProjectTemplate(tx, scope, values);
						await auditTemplate(
							tx,
							audit,
							scope,
							AuditAction.PROJECT_TEMPLATE_CREATED,
							{ id: template.id, name: values.name },
							auditedContents(values),
						);
						return template;
					}),
				)
				.pipe(Effect.mapError(keepTypedTemplateError));

			revalidatePath("/settings/projects");
			return created;
		}),
);

/**
 * Replaces everything a template holds. References to removed teams and
 * employees are dropped; a departed employee may stay but not be added, which
 * `writeProjectTemplate` checks against what the template already holds.
 */
export const updateProjectTemplate = organizationAction(
	{
		name: "projectTemplate.update",
		requires: "orgAdmin",
		schema: projectTemplateInputSchema.extend({ templateId }),
	},
	({ actor, organizationId, input: { templateId, ...input } }) =>
		Effect.gen(function* () {
			const values = yield* normalizedTemplateInput(input);
			const existing = yield* readTemplate(
				organizationId,
				templateId,
				"projectTemplate.update:read",
			);
			const dbService = yield* DatabaseService;
			yield* dbService
				.query("projectTemplate.update", () =>
					auditedTransaction(dbService.db, async (tx, audit) => {
						const scope = { organizationId, userId: actor.userId };
						await shareLifecycleOrganization(tx, organizationId);
						await writeProjectTemplate(tx, { ...scope, templateId: existing.id }, values);
						await auditTemplate(
							tx,
							audit,
							scope,
							AuditAction.PROJECT_TEMPLATE_UPDATED,
							{ id: existing.id, name: values.name },
							auditedContents(values),
						);
					}),
				)
				.pipe(Effect.mapError(keepTypedTemplateError));

			revalidatePath("/settings/projects");
		}),
);

/** Deletes a template. Projects created from it are unaffected. */
export const deleteProjectTemplate = organizationAction(
	{ name: "projectTemplate.delete", requires: "orgAdmin", schema: templateId },
	({ actor, organizationId, input }) =>
		Effect.gen(function* () {
			const existing = yield* readTemplate(organizationId, input, "projectTemplate.delete:read");
			const dbService = yield* DatabaseService;
			const deleted = yield* dbService.query("projectTemplate.delete", () =>
				auditedTransaction(dbService.db, async (tx, audit) => {
					const found = await deleteProjectTemplateRow(tx, {
						organizationId,
						templateId: existing.id,
					});
					if (found) {
						await auditTemplate(
							tx,
							audit,
							{ userId: actor.userId, organizationId },
							AuditAction.PROJECT_TEMPLATE_DELETED,
							existing,
						);
					}
					return found;
				}),
			);
			if (!deleted) return yield* Effect.fail(templateNotFound(input));

			revalidatePath("/settings/projects");
		}),
);
