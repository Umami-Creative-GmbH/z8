import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import type { OwnRequestSources } from "./aggregate-own-requests";
import type { LegacyRequestKind } from "./get-self-service-requests";
import type {
	AbsenceOwnRequest,
	ExpenseReportOwnRequest,
	LegacyOwnRequest,
	MyRequestsItem,
	PersonalDetailsChangeOwnRequest,
} from "./own-request";

const loggerError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ error: loggerError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

const { aggregateOwnRequests } = await import("./aggregate-own-requests");

const NOW = parseInstant("2026-12-06T12:00:00Z");
const scope = { organizationId: "org-1", employeeId: "employee-1", userId: "user-1" };

function personalDetails(
	overrides: Partial<PersonalDetailsChangeOwnRequest> = {},
): PersonalDetailsChangeOwnRequest {
	return {
		sourceType: "personal_details_change",
		id: "pd-1",
		status: "pending",
		submittedAt: "2026-12-01T09:00:00Z",
		resolvedAt: null,
		decisionReason: null,
		actions: ["view"],
		href: "/settings/profile",
		facts: { part: "bank_account", validFrom: "2027-01-01" },
		...overrides,
	};
}

function absence(overrides: Partial<AbsenceOwnRequest> = {}): AbsenceOwnRequest {
	return {
		sourceType: "absence",
		id: "absence-1",
		status: "pending",
		submittedAt: "2026-12-01T09:00:00Z",
		resolvedAt: null,
		decisionReason: null,
		actions: ["cancel", "view"],
		href: "/absences",
		facts: { categoryName: "Vacation", startDate: "2026-12-21", endDate: "2026-12-24" },
		...overrides,
	};
}

function expenseReport(overrides: Partial<ExpenseReportOwnRequest> = {}): ExpenseReportOwnRequest {
	return {
		sourceType: "travel_expense_report",
		id: "report-1",
		status: "pending",
		submittedAt: "2026-12-01T09:00:00Z",
		resolvedAt: null,
		decisionReason: null,
		actions: ["view"],
		href: "/travel-expenses/reports/report-1",
		facts: {
			title: "Customer workshop",
			reportKind: "trip",
			itemType: null,
			startDate: "2026-11-02",
			endDate: "2026-11-04",
		},
		...overrides,
	};
}

/** A kind still listed by the central loader, in the envelope with its display text carried. */
function legacy<Kind extends LegacyRequestKind>(
	sourceType: Kind,
	overrides: Partial<LegacyOwnRequest<Kind>> = {},
): LegacyOwnRequest<Kind> {
	return {
		sourceType,
		id: `${sourceType}-1`,
		status: "pending",
		submittedAt: "2026-12-01T09:00:00Z",
		resolvedAt: null,
		decisionReason: null,
		actions: ["view"],
		href: "/somewhere",
		legacy: { sourceId: `${sourceType}-source-1`, title: "title", subtitle: "subtitle" },
		...overrides,
	};
}

/** Sources that list nothing, except those a test gives. */
function sources(overrides: Partial<OwnRequestSources> = {}): OwnRequestSources {
	return {
		time_correction: async () => [],
		absence: async () => [],
		travel_expense_claim: async () => [],
		travel_expense_report: async () => [],
		compliance_exception: async () => [],
		personal_details_change: async () => [],
		...overrides,
	};
}

function keys(items: MyRequestsItem[]) {
	return items.map((item) => `${item.sourceType}:${item.id}`);
}

describe("aggregateOwnRequests", () => {
	beforeEach(() => {
		loggerError.mockReset();
	});

	it("runs every source when no kinds are selected, and only the selected ones otherwise", async () => {
		const all = sources({
			absence: async () => [absence()],
			personal_details_change: async () => [personalDetails()],
		});

		const everything = await aggregateOwnRequests(all, { ...scope, now: NOW });
		expect(keys(everything.items).toSorted()).toEqual([
			"absence:absence-1",
			"personal_details_change:pd-1",
		]);

		const selected = await aggregateOwnRequests(all, {
			...scope,
			now: NOW,
			kinds: ["personal_details_change"],
		});
		expect(keys(selected.items)).toEqual(["personal_details_change:pd-1"]);
		expect(selected.counts.total).toBe(1);
	});

	it("isolates a failing source: logs its kind and organization, and still returns the others", async () => {
		const failure = new Error("connection reset");
		const result = await aggregateOwnRequests(
			sources({
				absence: async () => [absence()],
				travel_expense_report: async () => {
					throw failure;
				},
				// A source that throws before it returns a promise is isolated too.
				compliance_exception: (() => {
					throw failure;
				}) as unknown as OwnRequestSources["compliance_exception"],
				personal_details_change: async () => [personalDetails()],
			}),
			{ ...scope, now: NOW },
		);

		expect(keys(result.items).toSorted()).toEqual([
			"absence:absence-1",
			"personal_details_change:pd-1",
		]);
		expect(result.failedKinds.toSorted()).toEqual([
			"compliance_exception",
			"travel_expense_report",
		]);
		expect(loggerError).toHaveBeenCalledTimes(2);
		expect(loggerError).toHaveBeenCalledWith(
			expect.objectContaining({
				error: failure,
				sourceType: "travel_expense_report",
				organizationId: "org-1",
			}),
			expect.any(String),
		);
		expect(loggerError).toHaveBeenCalledWith(
			expect.objectContaining({ sourceType: "compliance_exception", organizationId: "org-1" }),
			expect.any(String),
		);
	});

	it("counts every loaded request at the injected now: in review, needing a fix, decided in the last 30 days", async () => {
		const result = await aggregateOwnRequests(
			sources({
				absence: async () => [
					absence({ id: "open" }),
					// A rejection the employee can fix is a required fix, never also a recent decision.
					absence({
						id: "fixable",
						status: "rejected",
						actions: ["fix", "view"],
						resolvedAt: "2026-12-05T12:00:00Z",
					}),
				],
				travel_expense_report: async () => [
					expenseReport({
						id: "returned",
						status: "returned",
						actions: ["fix", "view"],
						resolvedAt: "2026-12-04T12:00:00Z",
					}),
					// Exactly 30 days before now: still recent.
					expenseReport({
						id: "boundary",
						status: "approved",
						resolvedAt: "2026-11-06T12:00:00Z",
					}),
					// A millisecond earlier: no longer recent.
					expenseReport({
						id: "older",
						status: "approved",
						resolvedAt: "2026-11-06T11:59:59.999Z",
					}),
				],
				// Expired: neither in review nor decided.
				compliance_exception: async () => [
					{
						sourceType: "compliance_exception",
						id: "expired",
						status: "expired",
						submittedAt: "2026-12-01T09:00:00Z",
						resolvedAt: null,
						decisionReason: null,
						actions: ["view"],
						href: "/time-tracking",
						facts: {
							exceptionType: "overtime_daily",
							plannedDurationMinutes: 90,
							validFrom: "2026-12-01T09:00:00Z",
							validUntil: "2026-12-02T09:00:00Z",
						},
					},
				],
				personal_details_change: async () => [
					personalDetails({ id: "open" }),
					// A final rejection, view only: a decision.
					personalDetails({
						id: "rejected",
						status: "rejected",
						resolvedAt: "2026-12-06T11:00:00Z",
						decisionReason: "Wrong holder",
					}),
					personalDetails({
						id: "withdrawn",
						status: "withdrawn",
						resolvedAt: "2026-12-06T10:00:00Z",
					}),
				],
			}),
			{ ...scope, now: NOW },
		);

		expect(result.counts).toEqual({
			pending: 2,
			requiredFixes: 2,
			recentDecisions: 2,
			total: 9,
		});
	});

	it("orders work to fix first, then requests in review, then every other request, latest first", async () => {
		const result = await aggregateOwnRequests(
			sources({
				absence: async () => [
					absence({
						id: "decided-older",
						status: "approved",
						submittedAt: "2026-11-01T09:00:00Z",
						resolvedAt: "2026-11-20T09:00:00Z",
					}),
					absence({ id: "pending-older", submittedAt: "2026-11-30T09:00:00Z" }),
					absence({
						id: "fix-older",
						status: "rejected",
						actions: ["fix", "view"],
						submittedAt: "2026-11-01T09:00:00Z",
						resolvedAt: "2026-11-02T09:00:00Z",
					}),
				],
				personal_details_change: async () => [
					// A final rejection is a decision, below open work.
					personalDetails({
						id: "final-rejection",
						status: "rejected",
						submittedAt: "2026-12-01T09:00:00Z",
						resolvedAt: "2026-12-05T09:00:00Z",
					}),
					personalDetails({ id: "pending-newer", submittedAt: "2026-12-02T09:00:00Z" }),
				],
				travel_expense_report: async () => [
					expenseReport({
						id: "fix-newer",
						status: "returned",
						actions: ["fix", "view"],
						submittedAt: "2026-11-01T09:00:00Z",
						resolvedAt: "2026-12-03T09:00:00Z",
					}),
				],
			}),
			{ ...scope, now: NOW },
		);

		expect(keys(result.items)).toEqual([
			"travel_expense_report:fix-newer",
			"absence:fix-older",
			"personal_details_change:pending-newer",
			"absence:pending-older",
			"personal_details_change:final-rejection",
			"absence:decided-older",
		]);
	});

	it("reads every source with the same scope and one reading time, the current one when none is given", async () => {
		const asked: Array<{ kind: string; input: unknown }> = [];
		const recording = Object.fromEntries(
			(["absence", "personal_details_change", "compliance_exception"] as const).map((kind) => [
				kind,
				async (input: unknown) => {
					asked.push({ kind, input });
					return [];
				},
			]),
		) as Partial<OwnRequestSources>;

		await aggregateOwnRequests(sources(recording), { ...scope, now: NOW });
		expect(asked).toHaveLength(3);
		for (const { input } of asked) expect(input).toEqual({ ...scope, now: NOW });

		asked.length = 0;
		await aggregateOwnRequests(sources(recording), scope);
		const [first, ...rest] = asked.map(({ input }) => (input as { now: typeof NOW }).now);
		expect(first).toBeDefined();
		for (const now of rest) expect(now).toBe(first);
	});
});
