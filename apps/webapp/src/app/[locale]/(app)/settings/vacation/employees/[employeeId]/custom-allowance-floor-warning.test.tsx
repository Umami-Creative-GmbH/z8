/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProratedAllowance } from "@/lib/absences/prorated-allowance";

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

/** A minor's allowance whose youth minimum is 25 days (#2135). */
const minorAllowance: ProratedAllowance = {
	fullAllowance: 25,
	days: 25,
	reason: { kind: "none", cause: "full_year" },
	statutoryMinimum: { policyDays: 20, days: 25, youth: null },
	youthFloorDays: 25,
};

describe("custom allowance below the youth minimum (#2137)", () => {
	it("warns that the balance uses the youth minimum, without blocking the save", () => {
		render(<CustomAllowanceFloorWarning customAnnualDays="18" allowance={minorAllowance} />);
		expect(screen.getByRole("status").textContent).toBe(
			"Below the youth minimum (§ 19 Abs. 2 JArbSchG) of 25 days. You can save it, but the balance uses 25 days.",
		);
	});

	it("says nothing at or above the youth minimum, or without one", () => {
		const { container } = render(
			<>
				<CustomAllowanceFloorWarning customAnnualDays="25" allowance={minorAllowance} />
				<CustomAllowanceFloorWarning customAnnualDays="" allowance={minorAllowance} />
				<CustomAllowanceFloorWarning
					customAnnualDays="10"
					allowance={{ ...minorAllowance, youthFloorDays: undefined }}
				/>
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
