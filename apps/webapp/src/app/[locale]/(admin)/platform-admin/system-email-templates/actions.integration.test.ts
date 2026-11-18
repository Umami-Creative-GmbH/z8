import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const state = vi.hoisted(() => ({ id: "", role: "admin" }));
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: state.id, role: state.role, email: "synthetic-admin@example.test" },
			}),
		},
	},
}));
vi.mock("@/lib/email/email-service", () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));

import { renderPlatformSystemEmailTemplate } from "@/lib/email/system-template-renderer";
import {
	listPlatformSystemEmailTemplates,
	resetPlatformSystemEmailTemplate,
	savePlatformSystemEmailTemplate,
} from "./actions";

describe("global system overrides against canonical disposable PostgreSQL", () => {
	beforeAll(async () => {
		state.id = `email-test-${randomUUID()}`;
		await integrationAdminPool().query(
			'insert into "user" (id,name,email,role,email_verified) values ($1,$2,$3,$4,true)',
			[state.id, "Synthetic template admin", `${state.id}@example.test`, "admin"],
		);
	});
	afterAll(async () => {
		state.role = "admin";
		await resetPlatformSystemEmailTemplate("billing-trial-ending");
		await integrationAdminPool().query('delete from "user" where id=$1', [state.id]);
	});
	it("roundtrips create/update/document/plain text, sanitizes and restores built-in fallback on reset", async () => {
		state.role = "admin";
		await resetPlatformSystemEmailTemplate("billing-trial-ending");
		const entry = (await listPlatformSystemEmailTemplates()).find(
			(entry) => entry.key === "billing-trial-ending",
		);
		expect(entry?.override).toBeNull();
		const input = {
			templateKey: "billing-trial-ending" as const,
			subject: "Synthetic {{organizationName}}",
			html: "<p>Original {{daysRemaining}}</p><script>alert(1)</script>",
			plainText: "Plain {{daysRemaining}}",
			editorDocument: { type: "doc", content: [] },
		};
		expect(await savePlatformSystemEmailTemplate(input)).toEqual({ success: true });
		let saved = (await listPlatformSystemEmailTemplates()).find(
			(entry) => entry.key === input.templateKey,
		);
		expect(saved?.override).toMatchObject({
			subject: input.subject,
			html: "<p>Original {{daysRemaining}}</p>",
			plainText: input.plainText,
			editorDocument: input.editorDocument,
		});
		expect(
			await savePlatformSystemEmailTemplate({
				...input,
				subject: "Updated synthetic subject",
				html: "<p>Updated {{organizationName}}</p>",
			}),
		).toEqual({ success: true });
		saved = (await listPlatformSystemEmailTemplates()).find(
			(entry) => entry.key === input.templateKey,
		);
		expect(saved?.override?.subject).toBe("Updated synthetic subject");
		expect(
			await renderPlatformSystemEmailTemplate({
				templateKey: input.templateKey,
				data: { organizationName: "<Synthetic>", daysRemaining: 3 },
			}),
		).toMatchObject({
			usedOverride: true,
			subject: "Updated synthetic subject",
			html: "<p>Updated &lt;Synthetic&gt;</p>",
			plainText: "Plain 3",
		});
		expect(await resetPlatformSystemEmailTemplate(input.templateKey)).toEqual({ success: true });
		expect(
			(await listPlatformSystemEmailTemplates()).find((entry) => entry.key === input.templateKey)
				?.override,
		).toBeNull();
		expect(
			await renderPlatformSystemEmailTemplate({
				templateKey: input.templateKey,
				data: {
					organizationName: "Fixture",
					planName: "Synthetic",
					daysRemaining: 3,
					trialEndsAt: "Synthetic date",
					billingUrl: "https://example.test/billing",
				},
			}),
		).toMatchObject({ usedOverride: false, subject: "Your Z8 trial ends in 3 days" });
	});
	it.each(["user", "owner", "manager"])(
		"refuses %s global reads/save/reset without changing the override",
		async (role) => {
			state.role = "admin";
			const input = {
				templateKey: "billing-trial-ending" as const,
				subject: "Role refusal sentinel",
				html: "<p>Global synthetic body</p>",
				plainText: "Global synthetic body",
				editorDocument: { type: "doc" },
			};
			await savePlatformSystemEmailTemplate(input);
			state.role = role;
			expect(await listPlatformSystemEmailTemplates()).toEqual([]);
			expect(
				await savePlatformSystemEmailTemplate({ ...input, subject: "Forbidden" }),
			).toMatchObject({ success: false, errors: ["Unauthorized"] });
			expect(await resetPlatformSystemEmailTemplate(input.templateKey)).toMatchObject({
				success: false,
				errors: ["Unauthorized"],
			});
			state.role = "admin";
			expect(
				(await listPlatformSystemEmailTemplates()).find((entry) => entry.key === input.templateKey)
					?.override?.subject,
			).toBe(input.subject);
		},
	);
	it("refuses unknown variables before replacing a persisted global override", async () => {
		state.role = "admin";
		const before = (await listPlatformSystemEmailTemplates()).find(
			(entry) => entry.key === "billing-trial-ending",
		);
		expect(
			await savePlatformSystemEmailTemplate({
				templateKey: "billing-trial-ending",
				subject: "{{notAllowed}}",
				html: "<p>body</p>",
				editorDocument: { type: "doc" },
			}),
		).toMatchObject({ success: false });
		expect(
			(await listPlatformSystemEmailTemplates()).find(
				(entry) => entry.key === "billing-trial-ending",
			)?.override?.subject,
		).toBe(before?.override?.subject);
	});
	it("records the existing canonical rich-editor CSS refusal without replacing saved copy", async () => {
		state.role = "admin";
		const result = await savePlatformSystemEmailTemplate({
			templateKey: "billing-trial-ending",
			subject: "Synthetic rich CSS repro",
			html: "<style>@media (prefers-color-scheme: dark){li::marker{color:#c4c4c4}}</style><p>Synthetic body {{organizationName}}</p>",
			plainText: "Synthetic body {{organizationName}}",
			editorDocument: { type: "doc" },
		});
		expect(result).toEqual({ success: false, errors: ["Malformed variable placeholder syntax"] });
		expect(
			(await listPlatformSystemEmailTemplates()).find(
				(entry) => entry.key === "billing-trial-ending",
			)?.override?.subject,
		).not.toBe("Synthetic rich CSS repro");
	});
});
