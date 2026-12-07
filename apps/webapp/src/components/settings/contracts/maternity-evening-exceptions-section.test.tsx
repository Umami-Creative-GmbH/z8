/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { createTestTolgee } from "@/test/render-with-translations";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

const mocks = vi.hoisted(() => ({
	acknowledgeEveningExceptionAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/maternity-evening-exception-actions", () => mocks);
const inbox = vi.hoisted(() => ({ listStatutoryReviewsAction: vi.fn() }));
vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => inbox);
vi.mock("@/navigation", () => ({
	Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { MaternityEveningExceptionsSection } =
	await import("./maternity-evening-exceptions-section");

const item: StatutoryReviewItemWith<"maternity_evening_exception"> = {
	id: "finding-1",
	reviewDomain: "maternity_protection",
	domain: "maternity_protection",
	employeeId: "employee-1",
	employeeName: "Ada",
	kind: "muschg_evening_work",
	severity: "critical",
	subjectKey: "shift:a",
	periodStart: "2027-03-04",
	periodEnd: "2027-03-05",
	legalReference: "§ 5 Abs. 1 MuSchG",
	acknowledgementKind: "maternity_evening_exception",
	acknowledgementStatus: "none",
	acknowledgeable: true,
	listed: "review",
	inputFingerprint: "v1:fingerprint",
	detail: {
		type: "maternity_evening_exception",
		minutes: 90,
		from: new Date("2027-03-04T19:00:00Z"),
		until: new Date("2027-03-04T20:30:00Z"),
		ended: false,
		latestApplicationDay: "2027-02-20",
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
				<MaternityEveningExceptionsSection
					organizationId="org"
					organizationTimezone="Europe/Berlin"
					showWhenEmpty
				/>
			</QueryClientProvider>
		</TolgeeProvider>,
	);
}

describe("MaternityEveningExceptionsSection (#2119)", () => {
	afterEach(cleanup);
	beforeEach(() => vi.resetAllMocks());

	it("acknowledges only with every condition confirmed and the application's date", async () => {
		list(item);
		mocks.acknowledgeEveningExceptionAction.mockResolvedValue({ success: true, data: { id: "x" } });
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: "Acknowledge exception…" }));
		const submit = screen.getByRole("button", { name: "Acknowledge exception" });
		fireEvent.click(submit);
		await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(4));
		const boxes = screen.getAllByRole("checkbox");
		expect(boxes).toHaveLength(3);
		const alerts = screen.getAllByRole("alert");
		for (const [index, box] of boxes.entries()) {
			expect(box.getAttribute("aria-invalid")).toBe("true");
			expect(box.getAttribute("aria-describedby")).toContain(alerts[index].id);
		}
		expect(screen.getByRole("checkbox", { name: /medical certificate/ })).toBe(boxes[1]);
		for (const box of boxes) fireEvent.click(box);
		const received = screen.getByLabelText("Complete application received by the authority on");
		expect(received).toHaveProperty("max", "2027-02-20");
		fireEvent.change(received, { target: { value: "2027-02-15" } });
		expect(mocks.acknowledgeEveningExceptionAction).not.toHaveBeenCalled();
		fireEvent.click(submit);
		await waitFor(() =>
			expect(mocks.acknowledgeEveningExceptionAction).toHaveBeenCalledWith({
				employeeId: "employee-1",
				subjectKey: "shift:a",
				periodStart: "2027-03-04",
				expectedFingerprint: "v1:fingerprint",
				willingness: true,
				medicalClearance: true,
				loneWorkRiskRuledOut: true,
				applicationReceivedOn: "2027-02-15",
			}),
		);
	});

	it("says that a decision ended the exception, and shows what was acknowledged", async () => {
		list({
			...item,
			acknowledgementStatus: "stale",
			detail: {
				...item.detail,
				ended: true,
				acknowledgements: [
					{
						id: "a1",
						acknowledgedAt: new Date("2027-02-16T09:00:00Z"),
						acknowledgedByName: "Olga",
						applicationReceivedOn: "2027-02-15",
						covers: false,
					},
				],
			},
		});
		renderSection();
		await screen.findByText(/refusal or provisional prohibition ended/);
		expect(screen.getByText(/Conditions confirmed by Olga/)).toBeTruthy();
	});

	it("shows a refusal and lists again", async () => {
		list(item);
		mocks.acknowledgeEveningExceptionAction.mockResolvedValue({
			success: false,
			error: "ended",
			code: "ValidationError",
			refusal: "maternity_evening_ended",
		});
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: "Acknowledge exception…" }));
		for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
		fireEvent.change(screen.getByLabelText("Complete application received by the authority on"), {
			target: { value: "2027-02-15" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Acknowledge exception" }));
		await waitFor(() => expect(toast.error).toHaveBeenCalled());
		await waitFor(() => expect(inbox.listStatutoryReviewsAction).toHaveBeenCalledTimes(2));
		expect(inbox.listStatutoryReviewsAction).toHaveBeenLastCalledWith({
			domains: ["maternity_protection"],
			includeResolved: false,
		});
	});
});
