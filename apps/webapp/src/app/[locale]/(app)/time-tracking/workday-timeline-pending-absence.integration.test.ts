/**
 * #2236 (spec #2233, slice 2): the workday timeline reads pending absence requests from the
 * Absences source, on PostgreSQL. A pending request shows on the viewer-local day it was
 * submitted and on every day of its inclusive range; when the read fails, it is logged and the
 * day renders without pending absences.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const harness = vi.hoisted(() => ({
	failAbsenceRead: false,
	warnings: [] as Array<{ component: string; message: unknown }>,
}));

// The Absences source, made to fail on demand.
vi.mock("@/lib/absences/own-request-source", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/absences/own-request-source")>();
	return {
		...original,
		listAbsenceOwnRequests: (...args: Parameters<typeof original.listAbsenceOwnRequests>) => {
			if (harness.failAbsenceRead) {
				return Promise.reject(new Error("absence requests unavailable"));
			}
			return original.listAbsenceOwnRequests(...args);
		},
	};
});
vi.mock("@/lib/logger", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/logger")>();
	return {
		...original,
		createLogger: (component: string) => {
			const child = original.createLogger(component);
			const warn = child.warn.bind(child);
			child.warn = ((...args: unknown[]) => {
				harness.warnings.push({ component, message: args[1] });
				return (warn as (...input: unknown[]) => void)(...args);
			}) as typeof child.warn;
			return child;
		},
	};
});

const { getWorkdayTimelineData } = await import("./workday-timeline-data");

describe("workday timeline pending absence requests (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let worker: SeededEmployee;
	let vacation: string;

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		harness.failAbsenceRead = false;
		harness.warnings.length = 0;
		organizationId = await fixture.createOrganization();
		worker = await fixture.seedEmployee({ organizationId });
		vacation = randomUUID();
		await fixture.pool.query(
			`insert into absence_category (id, organization_id, type, name, updated_at)
			 values ($1, $2, 'vacation', 'Vacation', now())`,
			[vacation, organizationId],
		);
	});

	async function absence(input: {
		status: "pending" | "approved" | "rejected";
		startDate: string;
		endDate: string;
		submittedAt: string;
	}): Promise<string> {
		const id = randomUUID();
		await fixture.pool.query(
			`insert into absence_entry
			 (id, employee_id, organization_id, category_id, start_date, end_date, status, created_at, updated_at)
			 values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
			[
				id,
				worker.employeeId,
				organizationId,
				vacation,
				input.startDate,
				input.endDate,
				input.status,
				input.submittedAt,
			],
		);
		return id;
	}

	/** The pending request items of the day, as a viewer in Berlin sees it. */
	async function pendingRequestsOn(day: string) {
		const result = await getWorkdayTimelineData({
			employeeId: worker.employeeId,
			organizationId,
			timezone: "Europe/Berlin",
			locale: "en",
			dateParam: day,
		});
		if (!result.success) throw new Error(`Timeline unavailable: ${result.error}`);
		return result.data.items.filter((item) => item.type === "pending-request");
	}

	it("shows a pending absence on its viewer-local submission day and on each day of its range, also when the two lie apart", async () => {
		// 22:30 UTC on 1 July is already 2 July in Berlin.
		const pending = await absence({
			status: "pending",
			startDate: "2026-07-20",
			endDate: "2026-07-21",
			submittedAt: "2026-07-01T22:30:00Z",
		});
		// Decided requests are not pending requests, whatever their days.
		await absence({
			status: "approved",
			startDate: "2026-07-20",
			endDate: "2026-07-20",
			submittedAt: "2026-07-01T23:00:00Z",
		});

		for (const day of ["2026-07-02", "2026-07-20", "2026-07-21"]) {
			expect(await pendingRequestsOn(day)).toEqual([
				expect.objectContaining({
					id: `pending-request:absence:${pending}`,
					title: "Vacation",
					subtitle: "{startDate} – {endDate}",
					subtitleKey: "timeTracking.timeline.request.absence.dateRange",
					subtitleParams: { startDate: "2026-07-20", endDate: "2026-07-21" },
					sourceType: "absence",
					status: "pending",
					link: expect.objectContaining({ href: "/absences" }),
				}),
			]);
		}
		for (const day of ["2026-07-01", "2026-07-15", "2026-07-22"]) {
			expect(await pendingRequestsOn(day)).toEqual([]);
		}
	});

	/** A pending absence on 20 July in a category of the given organization, with a colour. */
	async function absenceInCategory(categoryOrganizationId: string, name: string, color: string) {
		const categoryId = randomUUID();
		await fixture.pool.query(
			`insert into absence_category (id, organization_id, type, name, color, updated_at)
			 values ($1, $2, 'vacation', $3, $4, now())`,
			[categoryId, categoryOrganizationId, name, color],
		);
		const id = randomUUID();
		await fixture.pool.query(
			`insert into absence_entry
			 (id, employee_id, organization_id, category_id, start_date, end_date, status, created_at, updated_at)
			 values ($1, $2, $3, $4, '2026-07-20', '2026-07-20', 'pending', '2026-07-01T08:00:00Z', '2026-07-01T08:00:00Z')`,
			[id, worker.employeeId, organizationId, categoryId],
		);
		return id;
	}

	/** Every item of the day, as a viewer in Berlin sees it. */
	async function itemsOn(day: string) {
		const result = await getWorkdayTimelineData({
			employeeId: worker.employeeId,
			organizationId,
			timezone: "Europe/Berlin",
			locale: "en",
			dateParam: day,
		});
		if (!result.success) throw new Error(`Timeline unavailable: ${result.error}`);
		return result.data.items;
	}

	it("names an absence and its pending request by their kind when the category is another organization's", async () => {
		const foreign = await absenceInCategory(
			await fixture.createOrganization(),
			"Foreign sabbatical",
			"#ff00aa",
		);

		const items = await itemsOn("2026-07-20");

		expect(items).toEqual([
			expect.objectContaining({
				id: `absence:${foreign}`,
				type: "absence",
				title: "Absence",
				color: null,
			}),
			expect.objectContaining({
				id: `pending-request:absence:${foreign}`,
				type: "pending-request",
				title: "Absence request",
				titleKey: "timeTracking.timeline.request.absence.title",
			}),
		]);
		expect(JSON.stringify(items)).not.toMatch(/Foreign sabbatical|#ff00aa/);
	});

	it("names an absence and its pending request by the organization's own category, with its colour", async () => {
		const own = await absenceInCategory(organizationId, "Sabbatical", "#00aaff");

		expect(await itemsOn("2026-07-20")).toEqual([
			expect.objectContaining({
				id: `absence:${own}`,
				type: "absence",
				title: "Sabbatical",
				color: "#00aaff",
			}),
			expect.objectContaining({
				id: `pending-request:absence:${own}`,
				type: "pending-request",
				title: "Sabbatical",
			}),
		]);
	});

	it("still renders the day without pending absences when the absence read fails, and logs it", async () => {
		await absence({
			status: "pending",
			startDate: "2026-07-20",
			endDate: "2026-07-20",
			submittedAt: "2026-07-01T08:00:00Z",
		});
		harness.failAbsenceRead = true;

		const result = await getWorkdayTimelineData({
			employeeId: worker.employeeId,
			organizationId,
			timezone: "Europe/Berlin",
			locale: "en",
			dateParam: "2026-07-20",
		});

		expect(result.success).toBe(true);
		if (!result.success) return;
		// The day's own absence still shows; only the pending request read is missing.
		expect(result.data.items.map((item) => item.type)).toEqual(["absence"]);
		expect(harness.warnings).toContainEqual({
			component: "WorkdayTimelineData",
			message: "Workday timeline pending absence requests could not be loaded",
		});
	});
});
