/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";

const mocks = vi.hoisted(() => ({
	getWorkingStudentMonitorAction: vi.fn(),
	listWorkingStudentReviewsAction: vi.fn(),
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
	listWorkingStudentReviewsAction: mocks.listWorkingStudentReviewsAction,
	acknowledgeWorkingStudentFindingAction: mocks.acknowledgeWorkingStudentFindingAction,
	recordWorkingStudentLectureFreePeriodAction: vi.fn(),
	recordWorkingStudentPriorWeeksAction: vi.fn(),
	voidWorkingStudentLectureFreePeriodAction: vi.fn(),
	voidWorkingStudentPriorWeeksAction: vi.fn(),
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

describe("WorkingStudentReviewsSection acknowledgement form", () => {
	afterEach(cleanup);
	beforeEach(() => vi.clearAllMocks());

	it("takes 2000 characters of reason and legal note once trimmed, refusing more inline (#2219)", async () => {
		mocks.listWorkingStudentReviewsAction.mockResolvedValue({
			success: true,
			data: [
				{
					employeeName: "Sam Student",
					finding: {
						id: "working_student_lecture_week:emp-1:2026-W48",
						organizationId: "org-1",
						employeeId: "emp-1",
						domain: "working_student",
						kind: "working_student_lecture_week",
						severity: "warning",
						subjectKey: "2026-W48",
						periodStart: "2026-11-23",
						periodEnd: "2026-11-29",
						legalReference: "§ 8 Abs. 1 Nr. 3 SGB IV",
						summary: {},
						inputFingerprint: "v1:shown",
						acknowledgementKind: null,
						acknowledgement: { status: "none" },
					},
				},
			],
		});
		mocks.acknowledgeWorkingStudentFindingAction.mockResolvedValue({
			success: true,
			data: { id: "ack-1", acknowledgedAt: new Date() },
		});
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={client}>
				<WorkingStudentReviewsSection organizationId="org-1" includeResolved={false} />
			</QueryClientProvider>,
		);

		await expectStatutoryFreeTextLimits({
			reason: await screen.findByRole("textbox", { name: "Reason" }),
			legalNote: screen.getByRole("textbox", { name: "Legal note (optional)" }),
			submit: () => fireEvent.click(screen.getByRole("button", { name: "Acknowledge" })),
			action: mocks.acknowledgeWorkingStudentFindingAction,
		});
	});
});
