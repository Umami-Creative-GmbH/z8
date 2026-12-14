/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AbsencePlanPreview } from "@/lib/absences/absence-plan-preview";
import { AbsencePlanPreviewPanel } from "./absence-plan-preview-panel";

vi.mock("next-intl", () => ({ useLocale: () => "en-GB" }));
vi.mock("@/navigation", () => ({
	Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));
vi.mock("@/hooks/use-display-context", () => ({
	useDisplayContext: () => ({ locale: "en-GB", timezone: "Europe/Berlin", timeFormat: "24h" }),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback?: string, params?: Record<string, unknown>) => {
			if (!fallback) return _key;
			return fallback.replace(/\{(\w+)\}/g, (_, key) => String(params?.[key] ?? `{${key}}`));
		},
	}),
}));

const riskyPreview: AbsencePlanPreview = {
	requestedAbsenceDays: 6,
	refusal: null,
	countsAgainstVacation: true,
	balances: [
		{
			year: 2026,
			chargedAbsenceDays: 6,
			futureYear: false,
			status: "available",
			remainingDays: 4,
			remainingAfterRequest: -2,
		},
	],
	evaluatedAt: "2026-10-18T08:30:00Z",
	workBalance: null,
	holidays: [
		{
			id: "holiday-1",
			name: "Spring Holiday",
			startDate: "2026-05-14",
			endDate: "2026-05-14",
		},
	],
	overlaps: [
		{
			id: "absence-1",
			startDate: "2026-05-14",
			endDate: "2026-05-15",
			status: "pending",
			categoryName: "Vacation",
		},
	],
	affectedShifts: [],
	coverage: {
		risks: [
			{
				date: "2026-05-15",
				subareaId: "front-desk",
				subareaName: "Front desk",
				startTime: "09:00",
				endTime: "17:00",
				minimumStaffCount: 2,
				staffCountAfterAbsence: 1,
				shiftDate: "2026-05-15",
			},
		],
		status: "complete",
		gaps: [],
	},
	notes: ["no_manager_auto_approval"],
};

const nonVacationPreview: AbsencePlanPreview = {
	...riskyPreview,
	countsAgainstVacation: false,
	balances: [],
	overlaps: [],
	coverage: { risks: [], status: "complete", gaps: [] },
	notes: ["does_not_reduce_vacation", "no_approval_required"],
};

const affectedShiftPreview: AbsencePlanPreview = {
	...riskyPreview,
	affectedShifts: [
		{
			id: "shift-1",
			subareaId: "kitchen-id",
			subareaName: "Kitchen",
			date: "2026-05-16",
			startTime: "12:00",
			endTime: "18:00",
			affectedStartTime: "12:00",
			affectedEndTime: "18:00",
		},
	],
	overlaps: [],
	coverage: { risks: [], status: "complete", gaps: [] },
	notes: ["normal_approval_path"],
};

const affectedShiftWithRiskPreview: AbsencePlanPreview = {
	...riskyPreview,
	affectedShifts: affectedShiftPreview.affectedShifts,
};

const affectedShiftWithoutRulesPreview: AbsencePlanPreview = {
	...affectedShiftPreview,
	coverage: { risks: [], status: "incomplete", gaps: ["rules_missing", "rules_partial"] },
};

const partialOvernightShiftPreview: AbsencePlanPreview = {
	...affectedShiftPreview,
	affectedShifts: [
		{
			id: "shift-night",
			subareaId: "kitchen-id",
			subareaName: null,
			date: "2026-05-15",
			startTime: "22:00",
			endTime: "06:00",
			affectedStartTime: "00:00",
			affectedEndTime: "02:00",
		},
	],
};

const unreadableCoveragePreview: AbsencePlanPreview = {
	...nonVacationPreview,
	coverage: { risks: [], status: "incomplete", gaps: ["read_failed"] },
};

describe("AbsencePlanPreviewPanel", () => {
	it("renders an advisory preview with a warning and no approval prediction", () => {
		render(<AbsencePlanPreviewPanel preview={riskyPreview} />);

		expect(screen.getByRole("heading", { name: "Smart planner" })).toBeTruthy();
		// The employee's own overlap, with its dates and status in the viewer's language.
		expect(
			screen.getByText(/^Overlaps your pending absence \(14\s?–\s?15 May 2026\)\.$/),
		).toBeTruthy();
		for (const prediction of ["Risky", "Likely", "Needs review"]) {
			expect(screen.queryByText(prediction)).toBeNull();
		}
		expect(screen.getByText(/It does not predict approval\./)).toBeTruthy();
	});

	it("explains the published-schedule limits of coverage evidence", () => {
		render(<AbsencePlanPreviewPanel preview={nonVacationPreview} />);

		const coverage = screen.getByRole("region", { name: "Coverage" });
		expect(coverage.textContent).toContain(
			"Based on published shifts, approved leave and configured coverage rules. Unpublished schedule changes are not considered, so no warning does not guarantee staffing or approval.",
		);
	});

	it("says when none of the requester's published shifts overlap the absence", () => {
		render(<AbsencePlanPreviewPanel preview={nonVacationPreview} />);

		expect(screen.getByText("None of your published shifts overlap this absence.")).toBeTruthy();
	});

	it("shows vacation balance impact for the selected category", () => {
		render(<AbsencePlanPreviewPanel preview={riskyPreview} />);

		expect(screen.getByText("Counts against vacation balance")).toBeTruthy();
	});

	it("shows non-vacation balance impact from structured balance data", () => {
		render(<AbsencePlanPreviewPanel preview={nonVacationPreview} />);

		expect(screen.getByText("Does not reduce vacation balance")).toBeTruthy();
		expect(screen.queryByText("Counts against vacation balance")).toBeNull();
	});

	it("renders compact coverage risk details by day and subarea", () => {
		render(<AbsencePlanPreviewPanel preview={riskyPreview} />);

		expect(screen.getByText("15 May 2026 · Front desk")).toBeTruthy();
		expect(screen.getByText("Friday, 09:00–17:00 · 1 available · 2 required")).toBeTruthy();
	});

	it("links an understaffed shift only when the response carries the planner's link", () => {
		const { rerender } = render(<AbsencePlanPreviewPanel preview={riskyPreview} />);
		expect(screen.queryByRole("link", { name: "Open affected shift" })).toBeNull();

		const shiftHref = "/scheduling?employeeId=me&date=2026-05-15";
		rerender(
			<AbsencePlanPreviewPanel
				preview={{
					...riskyPreview,
					coverage: {
						...riskyPreview.coverage,
						risks: riskyPreview.coverage.risks.map((risk) => ({ ...risk, shiftHref })),
					},
				}}
			/>,
		);
		expect(screen.getByRole("link", { name: "Open affected shift" }).getAttribute("href")).toBe(
			shiftHref,
		);
	});

	it("says that home office changes no staffing instead of denying affected shifts", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{
					...riskyPreview,
					affectedShifts: [],
					coverage: { status: "complete", gaps: [], risks: [], requesterStaysOnDuty: true },
				}}
			/>,
		);
		expect(
			screen.getByText("You still work during this absence, so it does not change staffing."),
		).toBeTruthy();
		expect(screen.queryByText("None of your published shifts overlap this absence.")).toBeNull();
	});

	it("says that colleagues' leave is uncertain without naming anyone", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{
					...riskyPreview,
					coverage: { ...riskyPreview.coverage, status: "incomplete", gaps: ["leave_unverified"] },
				}}
			/>,
		);
		expect(
			screen.getByText("Some colleagues' leave is undecided or its times could not be verified."),
		).toBeTruthy();
		expect(screen.getByText("Friday, 09:00–17:00 · 1 available · 2 required")).toBeTruthy();
	});

	it("renders affected published shifts without coverage risk", () => {
		render(<AbsencePlanPreviewPanel preview={affectedShiftPreview} />);

		expect(screen.getByText("No coverage warnings in the published schedule.")).toBeTruthy();
		expect(screen.getByText("16 May 2026 · Kitchen")).toBeTruthy();
		expect(screen.getByText("12:00-18:00 · whole shift affected")).toBeTruthy();
		expect(screen.queryByText(/kitchen-id/)).toBeNull();
	});

	it("shows the affected part of an overnight shift", () => {
		render(<AbsencePlanPreviewPanel preview={partialOvernightShiftPreview} />);

		expect(screen.getByText("15 May 2026 · Unknown subarea")).toBeTruthy();
		expect(screen.getByText("22:00-06:00 (ends next day) · away 00:00-02:00")).toBeTruthy();
	});

	it("keeps missing and partial coverage rules visibly incomplete", () => {
		render(<AbsencePlanPreviewPanel preview={affectedShiftWithoutRulesPreview} />);

		expect(
			screen.getByText(
				"Coverage evidence is incomplete, so missing warnings don't mean staffing is adequate.",
			),
		).toBeTruthy();
		expect(screen.getByText("No coverage rules apply to some of your affected work.")).toBeTruthy();
		expect(
			screen.getByText("Coverage rules apply to only part of your affected work."),
		).toBeTruthy();
		expect(screen.queryByText("No coverage warnings in the published schedule.")).toBeNull();
		expect(screen.getByText("16 May 2026 · Kitchen")).toBeTruthy();
	});

	it("shows unreadable coverage evidence instead of an all-clear", () => {
		render(<AbsencePlanPreviewPanel preview={unreadableCoveragePreview} />);

		expect(screen.getByText("Published shifts or coverage rules could not be read.")).toBeTruthy();
		expect(screen.queryByText("None of your published shifts overlap this absence.")).toBeNull();
	});

	it("keeps known coverage warnings alongside incomplete evidence", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{
					...riskyPreview,
					coverage: { ...riskyPreview.coverage, status: "incomplete", gaps: ["unsupported"] },
				}}
			/>,
		);

		expect(screen.getByText("Friday, 09:00–17:00 · 1 available · 2 required")).toBeTruthy();
		expect(screen.getByText("Some request or schedule times could not be evaluated.")).toBeTruthy();
	});

	it("renders affected published shifts with coverage risk details", () => {
		render(<AbsencePlanPreviewPanel preview={affectedShiftWithRiskPreview} />);

		expect(screen.getByText("15 May 2026 · Front desk")).toBeTruthy();
		expect(screen.getByText("Friday, 09:00–17:00 · 1 available · 2 required")).toBeTruthy();
		expect(screen.getByText("16 May 2026 · Kitchen")).toBeTruthy();
		expect(screen.getByText("12:00-18:00 · whole shift affected")).toBeTruthy();
	});

	it("explains each structured note in the viewer's language", () => {
		render(<AbsencePlanPreviewPanel preview={riskyPreview} />);

		expect(
			screen.getByText(
				"No manager is assigned, so this request follows the current auto-approval behavior.",
			),
		).toBeTruthy();
		render(<AbsencePlanPreviewPanel preview={nonVacationPreview} />);
		expect(screen.getByText("This absence type does not reduce vacation balance.")).toBeTruthy();
		expect(screen.getByText("This absence type does not require approval.")).toBeTruthy();
	});

	it("falls back to a localized line when there are no notes", () => {
		render(<AbsencePlanPreviewPanel preview={{ ...riskyPreview, notes: [] }} />);

		expect(screen.getByText("Planner checked the available request signals.")).toBeTruthy();
	});

	it("keeps the approval section neutral when nothing is flagged", () => {
		const { container } = render(<AbsencePlanPreviewPanel preview={affectedShiftPreview} />);

		const approval = screen.getByRole("region", { name: "Approval" });
		expect(approval.textContent).toContain("Request follows the normal approval path.");
		expect(approval.textContent).toContain("No warnings found in the available evidence.");
		expect(approval.textContent).not.toContain("No approval warnings");
		expect(container.querySelector(".tabler-icon-check")).toBeNull();
	});

	it("lists a negative work balance among the approval warnings", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{
					...nonVacationPreview,
					workBalance: {
						currentBalanceMinutes: 0,
						drawnMinutes: 60,
						projectedBalanceMinutes: -60,
						wouldBeNegative: true,
					},
				}}
			/>,
		);

		const approval = screen.getByRole("region", { name: "Approval" });
		expect(approval.textContent).toContain("Work balance would be negative after this request.");
		expect(approval.textContent).not.toContain("No warnings found in the available evidence.");
	});

	it("renders non-blocking unavailable copy for an error", () => {
		render(<AbsencePlanPreviewPanel error="Preview failed" />);

		expect(
			screen.getByText("Planning preview unavailable. You can still submit your request."),
		).toBeTruthy();
	});

	it("renders accessible loading copy", () => {
		const { container } = render(<AbsencePlanPreviewPanel isLoading />);

		expect(screen.getByText("Checking balance, holidays, and coverage…")).toBeTruthy();
		expect(container.querySelector("svg")?.className.baseVal).toContain("motion-safe:animate-spin");
	});

	it("renders nothing without preview, loading state, or error", () => {
		const { container } = render(<AbsencePlanPreviewPanel />);

		expect(container.firstChild).toBeNull();
	});

	it("shows a refusal for vacation that covers no working day", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{ ...nonVacationPreview, requestedAbsenceDays: 0, refusal: "no_working_days" }}
			/>,
		);

		expect(screen.getByRole("alert").textContent).toBe("This range contains no working days.");
	});
});

describe("AbsencePlanPreviewPanel vacation balance by year (#1340)", () => {
	const acrossNewYear: AbsencePlanPreview = {
		...riskyPreview,
		requestedAbsenceDays: 3,
		balances: [
			{
				year: 2026,
				chargedAbsenceDays: 2,
				futureYear: false,
				status: "available",
				remainingDays: 5,
				remainingAfterRequest: 3,
			},
			{
				year: 2027,
				chargedAbsenceDays: 1,
				futureYear: true,
				status: "available",
				remainingDays: 0.5,
				remainingAfterRequest: -0.5,
			},
		],
	};

	function yearRow(year: number) {
		return screen.getByRole("listitem", { name: String(year) });
	}

	it("shows each year's charged days, recorded balance and estimate after the request", () => {
		render(<AbsencePlanPreviewPanel preview={acrossNewYear} />);

		expect(yearRow(2026).textContent).toContain("2 days charged");
		expect(yearRow(2026).textContent).toContain("Current recorded balance5 days");
		expect(yearRow(2026).textContent).toContain("Estimated after request3 days");
		expect(yearRow(2027).textContent).toContain("1 day charged");
		expect(yearRow(2027).textContent).toContain("Estimated after request-0.5 days");
	});

	it("warns about a year the request exceeds, noting uncounted future carryover and accrual", () => {
		render(<AbsencePlanPreviewPanel preview={acrossNewYear} />);

		expect(yearRow(2027).textContent).toContain(
			"This request exceeds your recorded balance for 2027.",
		);
		expect(yearRow(2027).textContent).toContain(
			"Carryover and accrual for 2027 are not counted yet.",
		);
		expect(yearRow(2026).textContent).not.toContain("exceeds");
	});

	it("names when the balances were read and that they are estimates", () => {
		render(<AbsencePlanPreviewPanel preview={acrossNewYear} />);

		const balance = screen.getByRole("region", { name: "Balance" });
		expect(balance.textContent).toContain("Recorded balances as of 18 Oct 2026, 10:30");
		expect(balance.textContent).toContain("Estimates, not guaranteed future balances.");
	});

	it("shows a year without balance evidence as unavailable, never as zero", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{
					...acrossNewYear,
					balances: [
						acrossNewYear.balances[0],
						{
							year: 2027,
							chargedAbsenceDays: 1,
							futureYear: true,
							status: "unavailable",
							reason: "missing_policy",
						},
					],
				}}
			/>,
		);

		expect(yearRow(2026).textContent).toContain("Estimated after request3 days");
		expect(yearRow(2027).textContent).toContain(
			"Balance unavailable: no vacation policy covers 2027 yet. You can still submit.",
		);
		expect(yearRow(2027).textContent).not.toContain("0 days");
	});

	it("explains a conflicting policy and a failed read", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{
					...acrossNewYear,
					balances: [
						{
							year: 2026,
							chargedAbsenceDays: 2,
							futureYear: false,
							status: "unavailable",
							reason: "conflicting_policy",
						},
						{
							year: 2027,
							chargedAbsenceDays: 1,
							futureYear: true,
							status: "unavailable",
							reason: "read_failed",
						},
					],
				}}
			/>,
		);

		expect(yearRow(2026).textContent).toContain(
			"Balance unavailable: conflicting vacation policies for 2026 need review. You can still submit.",
		);
		expect(yearRow(2027).textContent).toContain(
			"Balance unavailable: the 2027 balance could not be read. You can still submit.",
		);
	});
});

describe("AbsencePlanPreviewPanel for time off in lieu", () => {
	it("shows the projected work balance and warns when it would be negative", () => {
		render(
			<AbsencePlanPreviewPanel
				preview={{
					...nonVacationPreview,
					workBalance: {
						currentBalanceMinutes: 240,
						drawnMinutes: 480,
						projectedBalanceMinutes: -240,
						wouldBeNegative: true,
					},
				}}
			/>,
		);

		const section = screen.getByRole("region", { name: "Work balance" });
		expect(section.textContent).toContain("+4:00h");
		expect(section.textContent).toContain("-8:00h");
		expect(section.textContent).toContain("-4:00h");
		expect(section.textContent).toContain(
			"Your work balance would be negative after this request.",
		);
	});
});
