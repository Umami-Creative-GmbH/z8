/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

const mocks = vi.hoisted(() => ({
	getWorkingStudentMonitorAction: vi.fn(),
	listStatutoryReviewsAction: vi.fn(),
	acknowledgeWorkingStudentFindingAction: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, unknown>) =>
			Object.entries(params ?? {}).reduce(
				(text, [k, v]) => text.replaceAll(`{${k}}`, String(v)),
				fallback,
			),
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/app/[locale]/(app)/settings/contracts/working-student-actions", () => ({
	getWorkingStudentMonitorAction: mocks.getWorkingStudentMonitorAction,
	acknowledgeWorkingStudentFindingAction: mocks.acknowledgeWorkingStudentFindingAction,
	recordWorkingStudentLectureFreePeriodAction: vi.fn(),
	recordWorkingStudentPriorWeeksAction: vi.fn(),
	voidWorkingStudentLectureFreePeriodAction: vi.fn(),
	voidWorkingStudentPriorWeeksAction: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));

vi.mock("@/navigation", () => ({
	Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
		<a href={href}>{children}</a>
	),
}));

const { WorkingStudentMonitorCard } = await import("./working-student-monitor-card");
// No test file of its own: its acknowledgement form is covered here, beside the card it shares
// its actions and query keys with.
const { WorkingStudentReviewsSection } = await import("./working-student-reviews-section");
const { UserPreferencesProvider } =
	await import("@/components/providers/user-preferences-provider");

function renderCard(timeFormat: "24h" | "12h") {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<UserPreferencesProvider timeFormat={timeFormat}>
			<QueryClientProvider client={client}>
				<WorkingStudentMonitorCard organizationId="org-1" employeeId="emp-1" canManage={false} />
			</QueryClientProvider>
		</UserPreferencesProvider>,
	);
}

describe("WorkingStudentMonitorCard daytime band", () => {
	afterEach(cleanup);

	beforeEach(() => {
		mocks.getWorkingStudentMonitorAction.mockResolvedValue({
			success: true,
			data: {
				applies: true,
				currentlyWorkingStudent: true,
				audience: "restricted",
				daytimeBand: { startMinute: 18 * 60, endMinute: 1440 },
				rolling: null,
				weeks: [],
				findings: [],
				lectureFreePeriods: [],
				priorWeeks: null,
			},
		});
	});

	it("writes the band in 24-hour time, the end of the day as 24:00", async () => {
		renderCard("24h");

		expect(await screen.findByText(/weekday daytime work \(18:00–24:00\)/)).toBeTruthy();
	});

	it("writes the band in the reader's 12-hour time, the end of the day as midnight", async () => {
		renderCard("12h");

		expect(await screen.findByText(/weekday daytime work \(6:00 PM–12:00 AM\)/)).toBeTruthy();
	});
});

/** A lecture week of 27.5 hours, as the review inbox lists it. */
const lectureWeek: StatutoryReviewItemWith<"working_student_week"> = {
	id: "working_student_lecture_week:emp-1:2026-W48",
	reviewDomain: "working_student",
	domain: "working_student",
	employeeId: "emp-1",
	employeeName: "Sam Student",
	kind: "working_student_lecture_week",
	severity: "warning",
	subjectKey: "2026-W48",
	periodStart: "2026-11-23",
	periodEnd: "2026-11-30",
	legalReference: "§ 6 Abs. 1 Nr. 3 SGB V",
	acknowledgementKind: "working_student_over_20h_week",
	acknowledgementStatus: "none",
	acknowledgeable: true,
	listed: "review",
	inputFingerprint: "v1:shown",
	detail: {
		type: "working_student_week",
		target: {
			employeeId: "emp-1",
			findingKind: "working_student_lecture_week",
			weekStart: "2026-11-23",
		},
		figures: { used: { unit: "minutes", value: 1650 }, limit: { unit: "minutes", value: 1200 } },
		documentedReason: null,
	},
};

describe("WorkingStudentReviewsSection", () => {
	afterEach(cleanup);
	beforeEach(() => vi.clearAllMocks());

	function renderReviews(item: typeof lectureWeek, includeResolved = false) {
		mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([item]));
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<WorkingStudentReviewsSection organizationId="org-1" includeResolved={includeResolved} />
			</QueryClientProvider>,
		);
	}
	const form = () => screen.queryByRole("button", { name: "Acknowledge" });

	it("shows the week's figures and offers the form exactly while it is acknowledgeable and undocumented", async () => {
		renderReviews(lectureWeek);
		expect(
			await screen.findByText("27.5 h of weekday daytime work in a lecture week (limit 20 h)"),
		).toBeTruthy();
		expect(form()).toBeTruthy();
		cleanup();

		renderReviews({ ...lectureWeek, acknowledgeable: false });
		await screen.findByText("Sam Student");
		expect(form()).toBeNull();
		cleanup();

		renderReviews(
			{
				...lectureWeek,
				acknowledgementStatus: "current",
				detail: { ...lectureWeek.detail, documentedReason: "Project week" },
			},
			true,
		);
		expect(await screen.findByText("Project week")).toBeTruthy();
		expect(form()).toBeNull();
		expect(mocks.listStatutoryReviewsAction).toHaveBeenLastCalledWith({
			domains: ["working_student"],
			includeResolved: true,
		});
	});

	it("acknowledges the week shown", async () => {
		mocks.acknowledgeWorkingStudentFindingAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1", acknowledgedAt: new Date() },
		});
		renderReviews(lectureWeek);
		fireEvent.change(await screen.findByRole("textbox", { name: "Reason" }), {
			target: { value: "Project week" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));

		await waitFor(() =>
			expect(mocks.acknowledgeWorkingStudentFindingAction).toHaveBeenCalledWith({
				employeeId: "emp-1",
				findingKind: "working_student_lecture_week",
				weekStart: "2026-11-23",
				expectedInputFingerprint: "v1:shown",
				reason: "Project week",
				legalNote: null,
			}),
		);
	});

	it("takes 2000 characters of reason and legal note once trimmed, refusing more inline (#2219)", async () => {
		mocks.acknowledgeWorkingStudentFindingAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1", acknowledgedAt: new Date() },
		});
		renderReviews(lectureWeek);

		await expectStatutoryFreeTextLimits({
			reason: await screen.findByRole("textbox", { name: "Reason" }),
			legalNote: screen.getByRole("textbox", { name: "Legal note (optional)" }),
			submit: () => fireEvent.click(screen.getByRole("button", { name: "Acknowledge" })),
			action: mocks.acknowledgeWorkingStudentFindingAction,
		});
	});
});
