/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewDomain } from "@/lib/statutory/review-domains";
import type { StatutoryReviewInboxItem } from "@/lib/statutory/review-inbox";
import { createTestTolgee } from "@/test/render-with-translations";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

// #2226: the limits to act on, read with Youth & Apprentice's sections through one page action.

const mocks = vi.hoisted(() => ({ listStatutoryReviewsAction: vi.fn() }));

vi.mock("@/navigation", () => ({
	Link: ({ href, children }: { href: string; children: ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/youth-sector-exception-actions", () => ({
	acknowledgeYouthSectorExceptionAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/minor-contractor-review-actions", () => ({
	acknowledgeMinorContractorReviewAction: vi.fn(),
}));

const { StatutoryMonitorFindingsSection } = await import("./statutory-monitor-findings-section");
const { MinorContractorReviewsSection } = await import("./minor-contractor-reviews-section");
const { YouthSectorExceptionsSection } = await import("./youth-sector-exceptions-section");
const { invalidateStatutoryReviewViews } = await import("./statutory-review-query-keys");

const base = {
	severity: "critical",
	periodStart: "2027-03-01",
	periodEnd: "2027-04-01",
	acknowledgementKind: null,
	acknowledgementStatus: null,
	acknowledgeable: false,
	listed: "monitor",
	inputFingerprint: "v1:shown",
} as const;

const minijob: StatutoryReviewInboxItem = {
	...base,
	id: "minijob",
	reviewDomain: "minijob",
	domain: "minijob",
	employeeId: "e1",
	employeeName: "Mia Minijob",
	kind: "minijob_rolling_cap",
	subjectKey: "2027-03",
	legalReference: "§ 8 SGB IV",
	detail: {
		type: "scheduling_limit",
		warning: {
			type: "statutory",
			employeeId: "e1",
			findingId: "minijob",
			statutoryKind: "minijob_rolling_cap",
			domain: "minijob",
			severity: "critical",
			subjectKey: "2027-03",
			legalReference: "§ 8 SGB IV",
			summary: { tier: "exceeded" },
			acknowledgementStatus: null,
			blocksPublication: false,
		},
	},
};

const workBan: StatutoryReviewInboxItem = {
	...base,
	id: "ban",
	reviewDomain: "maternity_protection",
	domain: "maternity_protection",
	employeeId: "e2",
	// Their name cannot be read: the inbox names them by id.
	employeeName: "e2",
	kind: "muschg_work_ban",
	subjectKey: "shift:s1",
	legalReference: "§ 3 MuSchG",
	detail: { type: "maternity_limit", limit: "muschg_work_ban" },
};

/** A review subject, shown by its own section: not a limit to act on. */
const eveningWork: StatutoryReviewInboxItem = {
	...workBan,
	id: "evening",
	employeeName: "Eva Abend",
	kind: "muschg_evening_work",
	listed: "review",
	detail: {
		type: "maternity_evening_exception",
		minutes: 60,
		from: new Date("2027-03-04T19:00:00Z"),
		until: new Date("2027-03-04T20:00:00Z"),
		timezone: "Europe/Berlin",
		ended: false,
		latestApplicationDay: "2027-03-02",
		acknowledgements: [],
	},
};

const BAN_TEXT = "Work planned or recorded in a maternity protection work-ban period";

function Page({
	domain = null,
	includeResolved = false,
}: {
	domain?: StatutoryReviewDomain | null;
	includeResolved?: boolean;
}) {
	const sections = { organizationId: "org", includeResolved };
	return (
		<>
			<StatutoryMonitorFindingsSection {...sections} domain={domain} />
			{domain === null || domain === "youth_apprentice" ? (
				<>
					<YouthSectorExceptionsSection {...sections} />
					<MinorContractorReviewsSection {...sections} />
				</>
			) : null}
		</>
	);
}

function renderPage(props: Parameters<typeof Page>[0] = {}, retry: 1 | false = false) {
	const client = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 20 } } });
	const tolgee = createTestTolgee("en", {});
	const wrap = (page: ReactNode) => (
		<TolgeeProvider tolgee={tolgee}>
			<QueryClientProvider client={client}>{page}</QueryClientProvider>
		</TolgeeProvider>
	);
	const { rerender } = render(wrap(<Page {...props} />));
	return { client, show: (next: Parameters<typeof Page>[0]) => rerender(wrap(<Page {...next} />)) };
}

const requests = () => mocks.listStatutoryReviewsAction.mock.calls.map(([request]) => request);

describe("StatutoryMonitorFindingsSection (#2226)", () => {
	afterEach(cleanup);
	beforeEach(() => vi.clearAllMocks());

	it("lists the limits to act on, maternity protection by its rule, each linked to the employee", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(
			reviewInboxPage([minijob, workBan, eveningWork]),
		);
		renderPage();

		expect((await screen.findByText("Mia Minijob")).getAttribute("href")).toBe(
			"/settings/employees/e1#contract",
		);
		expect(screen.getByText("e2")).toBeTruthy();
		expect(screen.getByText(BAN_TEXT)).toBeTruthy();
		expect(screen.queryByText("Eva Abend")).toBeNull();
		expect(screen.queryByRole("button", { name: /Record/ })).toBeNull();
	});

	it("opens the page with one read for every section", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([minijob]));
		renderPage();

		await screen.findByText("Mia Minijob");
		expect(requests()).toEqual([
			{
				domains: ["minijob", "short_term", "youth_apprentice", "maternity_protection"],
				includeResolved: false,
			},
		]);
	});

	it("reads one domain for a deep link and after an acknowledgement, and none for a domain without limits", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([minijob]));
		const { client, show } = renderPage({ domain: "minijob" });
		await screen.findByText("Mia Minijob");
		const minijobOnly = { domains: ["minijob"], includeResolved: false };
		expect(requests()).toEqual([minijobOnly]);

		await invalidateStatutoryReviewViews(client, "org", "minijob");
		expect(requests()).toEqual([minijobOnly, minijobOnly]);
		await invalidateStatutoryReviewViews(client, "org", "youth_apprentice");
		expect(requests()).toHaveLength(2);

		show({ domain: "arbzg_working_time" });
		expect(screen.queryByText("Mia Minijob")).toBeNull();
		expect(requests()).toHaveLength(2);
	});

	it("reads every domain but maternity protection again for Show resolved, keeping the limits on screen", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([minijob]));
		const { show } = renderPage();
		await screen.findByText("Mia Minijob");

		show({ includeResolved: true });

		expect(screen.getByText("Mia Minijob")).toBeTruthy();
		await waitFor(() => expect(requests()).toHaveLength(2));
		expect(requests()[1]).toEqual({
			domains: ["minijob", "short_term", "youth_apprentice", "maternity_protection"],
			includeResolved: true,
		});
	});

	it("names a domain that could not be judged or presented, beside the others' limits", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(
			reviewInboxPage([workBan], { unavailable: ["minijob"], unpresented: ["short_term"] }),
		);
		renderPage();

		expect(await screen.findByText(BAN_TEXT)).toBeTruthy();
		expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
			expect.stringContaining("Could not load the findings for Minijob."),
			expect.stringContaining("Could not load the findings for Short-Term."),
		]);
	});

	it("retries a failed read as one read, and a failed domain alone", async () => {
		mocks.listStatutoryReviewsAction
			.mockResolvedValueOnce({ success: false, error: "Connection lost" })
			.mockImplementationOnce(reviewInboxPage([minijob]));
		renderPage({}, 1);
		await screen.findByText("Mia Minijob");
		expect(requests()).toHaveLength(2);
		expect(requests()[1]).toEqual(requests()[0]);
		cleanup();
		vi.clearAllMocks();

		mocks.listStatutoryReviewsAction
			.mockImplementationOnce(reviewInboxPage([workBan], { unavailable: ["minijob"] }))
			.mockImplementationOnce(reviewInboxPage([minijob]));
		renderPage({}, 1);
		expect(await screen.findByText("Mia Minijob")).toBeTruthy();
		expect(screen.getByText(BAN_TEXT)).toBeTruthy();
		expect(requests()[1]).toEqual({ domains: ["minijob"], includeResolved: false });
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("hides a domain's rows once its refresh fails, keeping the others", async () => {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([minijob, workBan]));
		const { client } = renderPage();
		await screen.findByText(BAN_TEXT);

		mocks.listStatutoryReviewsAction.mockImplementation(
			reviewInboxPage([], { unavailable: ["maternity_protection"] }),
		);
		await invalidateStatutoryReviewViews(client, "org", "maternity_protection");

		expect((await screen.findByRole("alert")).textContent).toContain("Maternity Protection");
		expect(screen.queryByText(BAN_TEXT)).toBeNull();
		expect(screen.getByText("Mia Minijob")).toBeTruthy();
	});

	it("says once that the read failed", async () => {
		mocks.listStatutoryReviewsAction.mockResolvedValue({ success: false, error: "No access" });
		renderPage({ domain: null });

		await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
	});
});
