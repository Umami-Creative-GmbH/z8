/* @vitest-environment jsdom */

/**
 * #2125: a name-only edit in the work policy dialog, from the rendered form through the real
 * server actions to PostgreSQL. The dialog fills from the version with the latest effective date,
 * so anything but the name and description would publish that scheduled version's rules today.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import type { CollectiveArrangement } from "@/lib/work-policy/collective-arrangement";
import { loadWorkPoliciesForExport } from "@/lib/work-policy/policy-queries";
import { plainDateAt, systemClock } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import { statutoryFixture } from "@/test/statutory-fixtures";

const harness = vi.hoisted(() => ({
	userId: null as string | null,
	organizationId: null as string | null,
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("next/server", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextServer(importOriginal),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (importOriginal) =>
	(await import("@/test/integration-harness")).nextCache(importOriginal),
);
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

const { createWorkPolicy, getWorkPolicy, publishWorkPolicyVersion } =
	await import("@/app/[locale]/(app)/settings/work-policies/actions");
const { WorkPolicyDialog } = await import("./work-policy-dialog");

const TODAY: CollectiveArrangement = {
	reference: "TVöD-K § 6.1",
	sector: "hospital_care",
	minFreeSundays: 15,
	holidayRule: "own_window",
	holidayWindowDays: 90,
};
const SCHEDULED: CollectiveArrangement = { ...TODAY, minFreeSundays: 10 };
const SCHEDULED_FROM = "2099-07-01";

describe("renaming a work policy in the dialog (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2125-rename");

	beforeEach(async () => {
		await fx.cleanup();
		const org = await fx.organization("a");
		const hr = await fx.employee(org, "hr", { role: "admin" });
		await fx.membership(org, hr, "admin");
		harness.userId = hr.userId;
		harness.organizationId = org.id;
		global.ResizeObserver = class {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
		Element.prototype.scrollIntoView = vi.fn();
	});
	afterEach(cleanup);
	afterAll(fx.cleanup);

	async function versions(policyId: string) {
		const { rows } = await admin.query<{ id: string; date: string; sealed: boolean }>(
			`select id, effective_from_date::text as date, sealed_at is not null as sealed
			 from work_policy_version where policy_id = $1 order by version_number`,
			[policyId],
		);
		return rows;
	}

	async function arrangementOn(date: string) {
		const { regulations } = await loadWorkPoliciesForExport(
			db,
			harness.organizationId as string,
			date,
		);
		return regulations.map(({ collectiveArrangement }) => collectiveArrangement);
	}

	it.each([
		["on", true],
		["off", false],
	])(
		"leaves a scheduled arrangement to its date, with versioning %s",
		async (_label, versioning) => {
			const created = await createWorkPolicy({
				name: "Hospital",
				scheduleEnabled: false,
				regulationEnabled: true,
				presenceEnabled: false,
				regulation: { maxDailyMinutes: 600, breakRules: [], collectiveArrangement: TODAY },
			});
			if (!created.success) throw new Error(created.error);
			const policyId = created.data.id;
			const published = await publishWorkPolicyVersion({
				policyId,
				effectiveFromDate: SCHEDULED_FROM,
				data: {
					scheduleEnabled: true,
					schedule: {
						scheduleCycle: "weekly",
						scheduleType: "simple",
						workingDaysPreset: "weekdays",
						hoursPerCycle: "30",
					},
					regulation: { breakRules: [], collectiveArrangement: SCHEDULED },
				},
			});
			if (!published.success) throw new Error(published.error);
			const before = await versions(policyId);
			expect(before).toMatchObject([{ sealed: true }, { date: SCHEDULED_FROM, sealed: true }]);

			const loaded = await getWorkPolicy(policyId);
			if (!loaded.success || !loaded.data) throw new Error("policy not found");
			const onSuccess = vi.fn();
			render(
				createElement(
					QueryClientProvider,
					{ client: new QueryClient() },
					createElement(WorkPolicyDialog, {
						open: true,
						onOpenChange: vi.fn(),
						organizationId: harness.organizationId as string,
						organizationTimezone: "Europe/Berlin",
						editingPolicy: loaded.data,
						workPolicyVersioningEnabled: versioning,
						onSuccess,
					}),
				),
			);
			fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Ward" } });
			fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Renamed" } });
			fireEvent.click(screen.getByRole("button", { name: "Save" }));
			await waitFor(() => expect(onSuccess).toHaveBeenCalled(), { timeout: 20_000 });

			expect(await getWorkPolicy(policyId)).toMatchObject({
				data: { name: "Ward", description: "Renamed" },
			});
			const today = plainDateAt(systemClock.nowInstant(), "Europe/Berlin").toString();
			expect(await arrangementOn(today)).toEqual([TODAY]);
			expect(await arrangementOn(SCHEDULED_FROM)).toEqual([SCHEDULED]);
			expect(await versions(policyId)).toEqual(before);
		},
	);
});
