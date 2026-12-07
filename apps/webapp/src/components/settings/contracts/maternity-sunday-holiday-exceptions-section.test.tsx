/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { createTestTolgee } from "@/test/render-with-translations";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

const mocks = vi.hoisted(() => ({
	acknowledgeSundayHolidayExceptionAction: vi.fn(),
}));
vi.mock(
	"@/app/[locale]/(app)/settings/contracts/maternity-sunday-holiday-exception-actions",
	() => mocks,
);
const inbox = vi.hoisted(() => ({ listStatutoryReviewsAction: vi.fn() }));
vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => inbox);
vi.mock("@/navigation", () => ({
	Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { MaternitySundayHolidayExceptionsSection } =
	await import("./maternity-sunday-holiday-exceptions-section");

const item: StatutoryReviewItemWith<"maternity_sunday_holiday_exception"> = {
	id: "finding-1",
	reviewDomain: "maternity_protection",
	domain: "maternity_protection",
	employeeId: "employee-1",
	employeeName: "Ada",
	kind: "muschg_sunday_holiday_work",
	severity: "critical",
	subjectKey: "shift:a",
	periodStart: "2027-03-07",
	periodEnd: "2027-03-08",
	legalReference: "§ 6 Abs. 1 MuSchG",
	acknowledgementKind: "maternity_sunday_holiday_exception",
	acknowledgementStatus: "none",
	acknowledgeable: true,
	listed: "review",
	inputFingerprint: "v1:fingerprint",
	detail: {
		type: "maternity_sunday_holiday_exception",
		minutes: 480,
		from: new Date("2027-03-07T08:00:00Z"),
		until: new Date("2027-03-07T16:00:00Z"),
		withoutSubstituteDay: false,
		acknowledgements: [],
	},
};
const list = (...items: readonly (typeof item)[]) =>
	inbox.listStatutoryReviewsAction.mockImplementation(reviewInboxPage(items));

function renderSection() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<TolgeeProvider tolgee={createTestTolgee()} fallback={null}>
			<QueryClientProvider client={client}>
				<MaternitySundayHolidayExceptionsSection
					organizationId="org"
					organizationTimezone="Europe/Berlin"
					showWhenEmpty
				/>
			</QueryClientProvider>
		</TolgeeProvider>,
	);
}

async function chooseGround() {
	fireEvent.click(screen.getByRole("combobox"));
	fireEvent.click(await screen.findByRole("option", { name: /§ 10 Abs. 1 Nr. 3 ArbZG/ }));
}

describe("MaternitySundayHolidayExceptionsSection (#2120)", () => {
	afterEach(cleanup);
	beforeEach(() => vi.resetAllMocks());

	it("acknowledges only with every condition confirmed and a ground chosen", async () => {
		list(item);
		mocks.acknowledgeSundayHolidayExceptionAction.mockResolvedValue({
			success: true,
			data: { id: "x" },
		});
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: "Acknowledge exception…" }));
		const submit = screen.getByRole("button", { name: "Acknowledge exception" });
		fireEvent.click(submit);
		await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(3));
		const boxes = screen.getAllByRole("checkbox");
		expect(boxes).toHaveLength(2);
		const alerts = screen.getAllByRole("alert");
		const fields = [
			...boxes,
			screen.getByRole("combobox", { name: "Sunday and holiday work is allowed by" }),
		];
		for (const [index, field] of fields.entries()) {
			expect(field.getAttribute("aria-invalid")).toBe("true");
			expect(field.getAttribute("aria-describedby")).toContain(alerts[index].id);
		}
		for (const box of boxes) fireEvent.click(box);
		await chooseGround();
		expect(mocks.acknowledgeSundayHolidayExceptionAction).not.toHaveBeenCalled();
		fireEvent.click(submit);
		await waitFor(() =>
			expect(mocks.acknowledgeSundayHolidayExceptionAction).toHaveBeenCalledWith({
				employeeId: "employee-1",
				subjectKey: "shift:a",
				periodStart: "2027-03-07",
				expectedFingerprint: "v1:fingerprint",
				willingness: true,
				loneWorkRiskRuledOut: true,
				arbzgGround: "abs_1_nr_3",
			}),
		);
	});

	it("says that the week has no substitute day, and offers no acknowledgement then", async () => {
		const lost = { ...item.detail, withoutSubstituteDay: true };
		list({ ...item, acknowledgeable: false, detail: lost });
		renderSection();
		await screen.findByText(/^The week of this work has no work-free substitute day/);
		expect(screen.queryByText(/no longer applies/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Acknowledge exception…" })).toBeNull();
		cleanup();

		// Acknowledged before the day was lost (#2228).
		list({
			...item,
			acknowledgeable: false,
			acknowledgementStatus: "no_longer_applies",
			detail: {
				...lost,
				acknowledgements: [
					{
						id: "a1",
						acknowledgedAt: new Date("2027-02-16T09:00:00Z"),
						acknowledgedByName: "Olga",
						arbzgGround: "abs_1_nr_4",
						covers: false,
					},
				],
			},
		});
		renderSection();
		await screen.findByText(/^Acknowledgement no longer applies: .*no work-free substitute day/);
		expect(screen.getByText(/Conditions confirmed by Olga.*§ 10 Abs. 1 Nr. 4/)).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Acknowledge exception…" })).toBeNull();
	});

	it("shows a refusal and lists again", async () => {
		list(item);
		mocks.acknowledgeSundayHolidayExceptionAction.mockResolvedValue({
			success: false,
			error: "no day",
			code: "ValidationError",
			refusal: "maternity_sunday_holiday_substitute_day",
		});
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: "Acknowledge exception…" }));
		for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
		await chooseGround();
		fireEvent.click(screen.getByRole("button", { name: "Acknowledge exception" }));
		await waitFor(() => expect(toast.error).toHaveBeenCalled());
		await waitFor(() => expect(inbox.listStatutoryReviewsAction).toHaveBeenCalledTimes(2));
		expect(inbox.listStatutoryReviewsAction).toHaveBeenLastCalledWith({
			domains: ["maternity_protection"],
			includeResolved: false,
		});
	});
});
