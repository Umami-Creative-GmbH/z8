/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProratedAllowance, StatutoryFloor } from "@/lib/absences/prorated-allowance";

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback?: string, values?: Record<string, string | number>) => {
			let output = fallback ?? _key;
			for (const [key, value] of Object.entries(values ?? {})) {
				output = output.replaceAll(`{${key}}`, String(value));
			}
			return output;
		},
	}),
	useTolgee: () => ({ getLanguage: () => "en" }),
}));

// The page module pulls in server actions and app providers; the warning needs none of them.
vi.mock("@/app/[locale]/(app)/approvals/actions", () => ({}));
vi.mock("../../actions", () => ({}));
vi.mock("../../assignment-actions", () => ({}));
vi.mock("@/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/absences/historical-vacation-usage-card", () => ({}));
vi.mock("@/components/settings/vacation/employee-leave-notices", () => ({}));
vi.mock("@/components/settings/vacation/employee-incapacity-reviews", () => ({}));
vi.mock("@/components/settings/vacation/severe-disability-status", () => ({}));
vi.mock("@/components/providers/view-refresh-provider", () => ({ useViewRefresh: vi.fn() }));

const { CustomAllowanceFloorWarning } = await import("./employee-allowance-edit-page-client");
const { VacationAllowanceExplanation } =
	await import("@/components/absences/vacation-allowance-explanation");

const youthFloor: StatutoryFloor = {
	days: 25,
	annualDays: 25,
	basis: "youth_minimum",
	proration: null,
};

describe("custom allowance below the statutory floor (#2137)", () => {
	it("warns that the balance uses the youth minimum, without blocking the save", () => {
		render(<CustomAllowanceFloorWarning customAnnualDays="18" floor={youthFloor} />);
		expect(screen.getByRole("status").textContent).toBe(
			"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days. You can save it, but the balance uses 25 days.",
		);
	});

	it("warns an adult's custom allowance below the policy's statutory minimum", () => {
		render(
			<CustomAllowanceFloorWarning
				customAnnualDays="15"
				floor={{ ...youthFloor, days: 20, annualDays: 20, basis: "policy_minimum" }}
			/>,
		);
		expect(screen.getByRole("status").textContent).toBe(
			"Below the statutory minimum (§ 3 BUrlG) of 20 days. You can save it, but the balance uses 20 days.",
		);
	});

	it("warns on an accrual policy too: a full-year minor saving 18 against 25", () => {
		render(<CustomAllowanceFloorWarning customAnnualDays="18" floor={youthFloor} accrualPolicy />);
		expect(screen.getByRole("status").textContent).toBe(
			"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days. You can save it, but the employee is still entitled to 25 days.",
		);
	});

	it("says nothing at or above the floor, or without one", () => {
		const { container } = render(
			<>
				<CustomAllowanceFloorWarning customAnnualDays="25" floor={youthFloor} />
				<CustomAllowanceFloorWarning customAnnualDays="" floor={youthFloor} />
				<CustomAllowanceFloorWarning customAnnualDays="10" floor={undefined} />
			</>,
		);
		expect(container.textContent).toBe("");
	});
});

describe("youth minimum not assessed (#2137)", () => {
	const unassessed: ProratedAllowance = {
		fullAllowance: 20,
		days: 20,
		reason: { kind: "none", cause: "full_year" },
		statutoryMinimum: { policyDays: 20, days: 20, youth: null, youthNotAssessed: true },
	};
	const note = /not assessed: no birthday is recorded/;

	it("shows HR the note", () => {
		render(<VacationAllowanceExplanation allowance={unassessed} year={2027} hrNotes />);
		expect(screen.getByText(note)).toBeTruthy();
	});

	it("never shows it where the employee sees their balance", () => {
		const { container } = render(
			<VacationAllowanceExplanation allowance={unassessed} year={2027} />,
		);
		expect(container.textContent).not.toMatch(note);
	});
});
