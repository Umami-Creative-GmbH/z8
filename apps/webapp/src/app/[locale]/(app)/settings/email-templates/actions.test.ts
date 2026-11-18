import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StubCaller } from "@/test/organization-action";

const mocks = vi.hoisted(() => ({
	caller: null as StubCaller | null,
	conditions: [] as unknown[],
	deleteWhere: undefined as unknown,
	insertValues: undefined as unknown,
	revalidatePath: vi.fn(),
	sendEmail: vi.fn(),
	findMany: vi.fn(),
	userFindFirst: vi.fn(),
	templates: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/cache", () => ({
	revalidatePath: mocks.revalidatePath,
}));

vi.mock("drizzle-orm", async (importOriginal) => ({
	...(await importOriginal<typeof import("drizzle-orm")>()),
	and: vi.fn((...conditions: unknown[]) => {
		mocks.conditions.push(...conditions);
		return { and: conditions };
	}),
	eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
}));

vi.mock("@/lib/effect/runtime", async () => {
	const { runtimeModuleOver } = await import("@/test/effect-runtime");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	return runtimeModuleOver(
		organizationActionStubLayer(() => mocks.caller, {
			db: {
				delete: vi.fn(() => ({
					where: vi.fn(async (where: unknown) => {
						mocks.deleteWhere = where;
					}),
				})),
				insert: vi.fn(() => ({
					values: vi.fn((values: unknown) => {
						mocks.insertValues = values;
						return {
							onConflictDoUpdate: vi.fn(async () => undefined),
						};
					}),
				})),
				query: {
					organizationEmailTemplate: { findMany: mocks.findMany },
					user: { findFirst: mocks.userFindFirst },
				},
			},
		}),
	);
});

vi.mock("@/lib/email/email-service", () => ({
	sendEmail: mocks.sendEmail,
}));

import { organizationEmailTemplate } from "@/db/schema";
import { validateEmailTemplateInput } from "@/lib/email/template-settings";
import {
	listEmailTemplates,
	resetEmailTemplate,
	saveEmailTemplate,
	sendEmailTemplateTest,
} from "./actions";

const orgAdmin: StubCaller = {
	userId: "user_1",
	activeOrganizationId: "org_1",
	membershipRole: "admin",
	employee: null,
};

/** A scoped manager: one level below the org admin these actions require. */
const scopedManager: StubCaller = {
	userId: "user_2",
	activeOrganizationId: "org_1",
	membershipRole: "member",
	employee: { id: "employee_2", role: "manager", former: false },
};

const validDraft = {
	templateKey: "password-reset" as const,
	subject: "Reset {{userName}}",
	html: "<p>{{resetUrl}}</p>",
	editorDocument: { root: { type: "email" } },
};

/** The listed templates of a successful `listEmailTemplates` call. */
async function listed() {
	const result = await listEmailTemplates();
	if (!result.success) throw new Error(result.error);
	return result.data;
}

describe("email template settings actions", () => {
	beforeEach(() => {
		mocks.conditions = [];
		mocks.deleteWhere = undefined;
		mocks.insertValues = undefined;
		mocks.caller = orgAdmin;
		mocks.revalidatePath.mockReset();
		mocks.findMany.mockReset();
		mocks.findMany.mockImplementation(async () => mocks.templates);
		mocks.userFindFirst.mockReset();
		mocks.userFindFirst.mockResolvedValue({ email: "admin@example.com" });
		mocks.sendEmail.mockReset();
		mocks.sendEmail.mockResolvedValue({ success: true });
		mocks.templates = [];
	});

	it("rejects unknown variables before saving", () => {
		const result = validateEmailTemplateInput({
			templateKey: "password-reset",
			subject: "Reset {{secret}}",
			html: "<p>{{resetUrl}}</p>",
			editorDocument: { root: {} },
			isEnabled: true,
		});

		expect(result.success).toBe(false);
		expect(result.errors).toContain("Unknown variable: secret");
	});

	it("accepts valid template input", () => {
		const result = validateEmailTemplateInput({
			templateKey: "password-reset",
			subject: "Reset your password, {{userName}}",
			html: "<p>{{resetUrl}}</p>",
			editorDocument: { root: { type: "email" } },
			isEnabled: true,
		});

		expect(result).toEqual({ success: true, errors: [] });
	});

	it("accepts valid template input without an enabled state", () => {
		const result = validateEmailTemplateInput({
			templateKey: "password-reset",
			subject: "Reset your password, {{userName}}",
			html: "<p>{{resetUrl}}</p>",
			editorDocument: { root: { type: "email" } },
		});

		expect(result).toEqual({ success: true, errors: [] });
	});

	it("rejects non-object editor documents", () => {
		const result = validateEmailTemplateInput({
			templateKey: "password-reset",
			subject: "Reset your password",
			html: "<p>{{resetUrl}}</p>",
			editorDocument: [],
			isEnabled: true,
		});

		expect(result.success).toBe(false);
		expect(result.errors).toContain("Editor document must be an object");
	});

	it("returns validation errors for malformed runtime input", () => {
		const result = validateEmailTemplateInput({
			templateKey: "not-a-template",
			subject: 123,
			editorDocument: null,
			plainText: false,
			isEnabled: "yes",
		} as never);

		expect(result.success).toBe(false);
		expect(result.errors).toEqual(
			expect.arrayContaining([
				"Unknown email template",
				"Subject must be a string",
				"HTML body must be a string",
				"Editor document must be an object",
				"Plain text body must be a string",
				"Enabled state must be a boolean",
			]),
		);
	});

	it("lists registry entries with system-prefilled drafts when no override exists", async () => {
		const templates = await listed();
		const passwordReset = templates.find((entry) => entry.key === "password-reset");

		expect(mocks.conditions).toContainEqual({
			eq: [organizationEmailTemplate.organizationId, "org_1"],
		});
		expect(passwordReset?.override).toBeNull();
		expect(passwordReset?.starterDraftPlainText).toContain("Reset your password");
		expect(passwordReset?.starterDraftPlainText).toContain("{{userName}}");
		expect(passwordReset?.starterDraftPlainText).toContain("{{resetUrl}}");
		expect(passwordReset?.starterDraftPlainText).not.toContain("Alex Morgan");
		expect(passwordReset?.starterDraftHtml).toContain("Reset your password");
		expect(passwordReset?.starterDraftHtml).toContain("{{resetUrl}}");
		expect(passwordReset?.starterDraftHtml).not.toContain("/reset-password?token=preview");
	});

	it("lists rendered system drafts with non-string preview values restored to tokens", async () => {
		const templates = await listed();
		const exportReady = templates.find((entry) => entry.key === "export-ready");

		expect(exportReady?.starterDraftHtml).toContain("Your data export is ready");
		expect(exportReady?.starterDraftHtml).toContain("{{categories}}");
		expect(exportReady?.starterDraftHtml).not.toContain("Time entries, Absences");
		expect(exportReady?.starterDraftPlainText).toContain("Your data export is ready");
		expect(exportReady?.starterDraftPlainText).toContain("{{categories}}");
		expect(exportReady?.starterDraftPlainText).not.toContain("Time entries, Absences");
	});

	it("states how long the export file stays available instead of a link lifetime", async () => {
		const templates = await listed();
		const exportReady = templates.find((entry) => entry.key === "export-ready");
		const plainText = exportReady?.starterDraftPlainText ?? "";

		expect(plainText).not.toMatch(/valid for 24 hours/i);
		expect(plainText).not.toMatch(/link expires/i);
		expect(plainText).toMatch(/available until\s+{{expiresAt}}/i);
		expect(plainText).toContain("{{downloadUrl}}");
	});

	it("restores numeric preview values without corrupting unrelated HTML", async () => {
		const templates = await listed();
		const absenceSubmitted = templates.find((entry) => entry.key === "absence-request-submitted");

		expect(absenceSubmitted?.starterDraftHtml).toMatch(/{{days}}(?:<!-- -->)? business days/);
		expect(absenceSubmitted?.starterDraftHtml).not.toContain("3 business days");
		expect(absenceSubmitted?.starterDraftHtml).toContain("color:#333");
		expect(absenceSubmitted?.starterDraftHtml).not.toContain("#{{days}}{{days}}{{days}}");
		expect(absenceSubmitted?.starterDraftPlainText).toContain("{{days}} business days");
		expect(absenceSubmitted?.starterDraftPlainText).not.toContain("3 business days");
	});

	it("lists registry entries with organization overrides when they exist", async () => {
		mocks.templates = [{ templateKey: "password-reset", subject: "Override", isEnabled: true }];

		const templates = await listed();

		expect(templates.find((entry) => entry.key === "password-reset")?.override).toEqual({
			templateKey: "password-reset",
			subject: "Override",
			isEnabled: true,
		});
	});

	it("treats disabled organization overrides as inactive defaults when listing", async () => {
		mocks.templates = [
			{
				templateKey: "password-reset",
				subject: "Stale override",
				html: "<p>stale custom content</p>",
				plainText: "stale custom content",
				isEnabled: false,
			},
		];

		const templates = await listed();
		const passwordReset = templates.find((entry) => entry.key === "password-reset");

		expect(passwordReset?.override).toBeNull();
		expect(passwordReset?.starterDraftPlainText).toContain("Reset your password");
		expect(passwordReset?.starterDraftPlainText).toContain("{{resetUrl}}");
		expect(passwordReset?.starterDraftPlainText).not.toContain("stale custom content");
	});

	it("saves sanitized rich editor templates scoped to the active organization", async () => {
		const result = await saveEmailTemplate({
			templateKey: "password-reset",
			subject: "Reset {{userName}}",
			html: '<style>@media (prefers-color-scheme: dark){li::marker{color:#c4c4c4}}</style><p>{{resetUrl}}</p><script>alert("x")</script>',
			editorDocument: { root: { type: "email" } },
		});

		expect(result).toEqual({ success: true, data: undefined });
		expect(mocks.insertValues).toMatchObject({
			organizationId: "org_1",
			templateKey: "password-reset",
			createdByUserId: "user_1",
			updatedByUserId: "user_1",
			isEnabled: true,
		});
		expect((mocks.insertValues as { html: string }).html).toBe("<p>{{resetUrl}}</p>");
		expect(mocks.revalidatePath).toHaveBeenCalledWith("/settings/email-templates");
	});

	it("deletes only the active organization template when resetting", async () => {
		const result = await resetEmailTemplate("password-reset");

		expect(result).toEqual({ success: true, data: undefined });
		expect(mocks.conditions).toContainEqual({
			eq: [organizationEmailTemplate.organizationId, "org_1"],
		});
		expect(mocks.conditions).toContainEqual({
			eq: [organizationEmailTemplate.templateKey, "password-reset"],
		});
		expect(mocks.revalidatePath).toHaveBeenCalledWith("/settings/email-templates");
	});

	it("test sends the sanitized draft to the current admin without persisting it", async () => {
		const result = await sendEmailTemplateTest({
			templateKey: "password-reset",
			subject: "Reset {{userName}}",
			html: '<p>{{resetUrl}}</p><script>alert("x")</script>',
			plainText: "Use {{resetUrl}}",
			editorDocument: { root: { type: "email" } },
			isEnabled: true,
		});

		expect(result).toEqual({ success: true, data: undefined });
		expect(mocks.insertValues).toBeUndefined();
		expect(mocks.sendEmail).toHaveBeenCalledWith({
			to: "admin@example.com",
			organizationId: "org_1",
			subject: "Reset Alex Morgan",
			html: "<p>https://app.z8-time.app/reset-password?token=preview</p>",
		});
	});

	it("test send preserves safe interpolated draft links", async () => {
		const result = await sendEmailTemplateTest({
			templateKey: "password-reset",
			subject: "Reset {{userName}}",
			html: '<a href="{{resetUrl}}">Reset password</a>',
			editorDocument: { root: { type: "email" } },
			isEnabled: true,
		});

		expect(result).toEqual({ success: true, data: undefined });
		expect(mocks.sendEmail).toHaveBeenCalledWith({
			to: "admin@example.com",
			organizationId: "org_1",
			subject: "Reset Alex Morgan",
			html: '<a href="https://app.z8-time.app/reset-password?token=preview">Reset password</a>',
		});
	});

	it("returns a generic error when test email sending fails", async () => {
		mocks.sendEmail.mockResolvedValue({ success: false, error: "SMTP password rejected" });

		const result = await sendEmailTemplateTest({
			templateKey: "password-reset",
			subject: "Reset {{userName}}",
			html: "<p>{{resetUrl}}</p>",
			editorDocument: { root: { type: "email" } },
			isEnabled: true,
		});

		expect(result).toMatchObject({ success: false, error: "Failed to send test email" });
		expect(JSON.stringify(result)).not.toContain("SMTP password rejected");
	});
	it.each([
		["listEmailTemplates", () => listEmailTemplates()],
		["saveEmailTemplate", () => saveEmailTemplate(validDraft)],
		["resetEmailTemplate", () => resetEmailTemplate("password-reset")],
		["sendEmailTemplateTest", () => sendEmailTemplateTest(validDraft)],
	] as const)("refuses a scoped manager (%s) without a redirect", async (_name, call) => {
		mocks.caller = scopedManager;

		const result = await call();

		expect(result).toMatchObject({ success: false, code: "AuthorizationError" });
		expect(mocks.findMany).not.toHaveBeenCalled();
		expect(mocks.insertValues).toBeUndefined();
		expect(mocks.deleteWhere).toBeUndefined();
		expect(mocks.sendEmail).not.toHaveBeenCalled();
	});

	it("refuses a draft with an unknown variable before saving", async () => {
		const result = await saveEmailTemplate({ ...validDraft, subject: "Reset {{secret}}" });

		expect(result).toMatchObject({
			success: false,
			code: "ValidationError",
			error: "Unknown variable: secret",
		});
		expect(mocks.insertValues).toBeUndefined();
	});

	it("refuses a draft whose body is empty once sanitized", async () => {
		const result = await saveEmailTemplate({ ...validDraft, html: "<script>alert(1)</script>" });

		expect(result).toMatchObject({ success: false, error: "HTML body is required" });
		expect(mocks.insertValues).toBeUndefined();
	});

	it("refuses to reset an unknown template", async () => {
		const result = await resetEmailTemplate("not-a-template" as never);

		expect(result).toMatchObject({
			success: false,
			code: "ValidationError",
			error: "Unknown email template",
		});
		expect(mocks.deleteWhere).toBeUndefined();
	});
});
