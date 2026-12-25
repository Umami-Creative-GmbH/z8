/**
 * #2423: the employee page opens an invitation draft while personnel files are
 * on. A draft's id is `draft:<uuid>`, which PostgreSQL refuses to compare with a
 * UUID column, so the page's real loaders run against a disposable database.
 * Only the request/session, SSO session store, Next cache and navigation, the
 * logger and the client view are replaced.
 */
import { randomUUID } from "node:crypto";
import type { ReactElement } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
}));

vi.mock("next/server", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextServer(importOriginal),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextCache(importOriginal),
);
vi.mock("next/navigation", async (importOriginal) => ({
	...(await importOriginal<typeof import("next/navigation")>()),
	redirect: (path: string) => {
		throw new Error(`redirect:${path}`);
	},
}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () =>
				harness.userId
					? {
							user: { id: harness.userId, role: "user" },
							session: {
								id: `session-${harness.userId}`,
								userId: harness.userId,
								activeOrganizationId: harness.organizationId,
							},
						}
					: null,
		},
	},
}));
vi.mock("@/lib/organization-mfa/organization-access", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/organization-mfa/organization-access")>()),
	canAccessOrganization: async () => true,
}));
vi.mock("@/lib/logger", () => {
	const silent = { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} };
	return { createLogger: () => ({ ...silent, child: () => silent }) };
});
vi.mock("./employee-detail-page-client", () => ({
	EmployeeDetailPageClient: "EmployeeDetailPageClient",
}));
vi.mock("./employee-personal-details-page", () => ({
	EmployeePersonalDetailsPage: "EmployeePersonalDetailsPage",
}));

const { default: EmployeeDetailPage } = await import("./page");

/** The page's content after its loaders ran: the client view with its props. */
async function openPage(employeeId: string) {
	const page = EmployeeDetailPage({ params: Promise.resolve({ employeeId }) }) as ReactElement<{
		children: ReactElement;
	}>;
	const content = page.props.children;
	const load = content.type as (
		props: unknown,
	) => Promise<ReactElement<Record<string, unknown>, string>>;
	return load(content.props);
}

describe("the employee page of an invitation draft with personnel files on", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let employee: { employeeId: string; userId: string };
	let draftPageId: string;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
		harness.organizationId = fixture.organizationId;
		employee = await fixture.seedEmployee();
		await fixture.pool.query(
			"update organization set personnel_files_enabled = true where id = $1",
			[fixture.organizationId],
		);
		const invitationId = randomUUID();
		const email = `${invitationId}@invitee.test`;
		await fixture.pool.query(
			`insert into invitation (id, organization_id, email, role, status, expires_at, inviter_id)
			 values ($1, $2, $3, 'member', 'pending', now() + interval '7 days', $4)`,
			[invitationId, fixture.organizationId, email, fixture.ownerUserId],
		);
		const { rows } = await fixture.pool.query<{ id: string }>(
			`insert into employee_invitation_draft (invitation_id, organization_id, normalized_email)
			 values ($1, $2, $3) returning id`,
			[invitationId, fixture.organizationId, email],
		);
		draftPageId = `draft:${rows[0]?.id}`;
	});

	afterAll(async () => {
		await fixture?.close();
	});

	it("opens the draft for an owner, without the views only a real employee has", async () => {
		harness.userId = fixture.ownerUserId;

		const view = await openPage(draftPageId);

		expect(view.type).toBe("EmployeeDetailPageClient");
		expect(view.props).toMatchObject({
			initialSnapshot: { data: { kind: "invitationDraft", encodedId: draftPageId } },
			personnelFile: null,
			equipment: null,
			personalDetails: null,
			emergencyContacts: null,
		});
	});

	it("still gives the owner a real employee's personnel file", async () => {
		harness.userId = fixture.ownerUserId;

		const view = await openPage(employee.employeeId);

		expect(view.props.personnelFile).toMatchObject({
			employeeId: employee.employeeId,
			categories: expect.arrayContaining(["contract", "payslip"]),
		});
	});

	it("sends a member below scoped manager back to settings", async () => {
		harness.userId = employee.userId;

		await expect(openPage(draftPageId)).rejects.toThrow("redirect:/en/settings");
	});
});
