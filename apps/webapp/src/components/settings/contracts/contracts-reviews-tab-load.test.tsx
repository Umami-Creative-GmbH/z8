/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, expect, it, vi } from "vitest";
import { statutoryReviewDomains } from "@/lib/statutory/review-domains";
import { createTestTolgee } from "@/test/render-with-translations";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

// #2231: Reviews & Conflicts with its real sections, over the one page action they all read.

const mocks = vi.hoisted(() => ({ listStatutoryReviewsAction: vi.fn() }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/navigation", () => ({ Link: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/[locale]/(app)/settings/contracts/actions", () => ({
	listContractsReviewQueueAction: vi.fn(async () => ({
		success: true,
		data: { migrationConflicts: [], departureReviews: [], migratedLegacyTermsCount: 0 },
	})),
	resolveContractMigrationConflictAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/bulk-actions", () => ({
	previewBulkContractActionAction: vi.fn(),
	submitBulkContractActionAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/employees/employee-offboarding.actions", () => ({
	resolveDepartureReviewAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));
// The sections' write actions, none of which a page load calls.
vi.mock("@/app/[locale]/(app)/settings/contracts/arbzg-working-time-actions", () => ({
	acknowledgeArbzgWorkingTimeFindingAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/maternity-evening-exception-actions", () => ({
	acknowledgeEveningExceptionAction: vi.fn(),
}));
vi.mock(
	"@/app/[locale]/(app)/settings/contracts/maternity-sunday-holiday-exception-actions",
	() => ({ acknowledgeSundayHolidayExceptionAction: vi.fn() }),
);
vi.mock("@/app/[locale]/(app)/settings/contracts/minijob-review-actions", () => ({
	acknowledgeMinijobExceedanceAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/minor-contractor-review-actions", () => ({
	acknowledgeMinorContractorReviewAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/on-call-actions", () => ({
	acknowledgeOnCallOutsideFrameAction: vi.fn(),
	acknowledgeOnCallShortNoticeAction: vi.fn(),
	listOnCallPayrollReferenceRowsAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/short-term-actions", () => ({
	acknowledgeShortTermBerufsmaessigkeitAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/sunday-rest-review-actions", () => ({
	acknowledgeSundayRestFindingAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/working-student-actions", () => ({
	acknowledgeWorkingStudentFindingAction: vi.fn(),
}));
vi.mock("@/app/[locale]/(app)/settings/contracts/youth-sector-exception-actions", () => ({
	acknowledgeYouthSectorExceptionAction: vi.fn(),
}));

const { ContractsReviewsTab } = await import("./contracts-reviews-tab");

afterEach(cleanup);

it("opens with one read of every review domain", async () => {
	mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([]));
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<TolgeeProvider tolgee={createTestTolgee("en", {})}>
			<QueryClientProvider client={client}>
				<ContractsReviewsTab organizationId="org-1" organizationTimezone="Europe/Berlin" />
			</QueryClientProvider>
		</TolgeeProvider>,
	);

	await waitFor(() => {
		expect(mocks.listStatutoryReviewsAction).toHaveBeenCalled();
		expect(client.isFetching()).toBe(0);
	});

	expect(mocks.listStatutoryReviewsAction).toHaveBeenCalledTimes(1);
	const [request] = mocks.listStatutoryReviewsAction.mock.calls[0];
	expect(request.includeResolved).toBe(false);
	expect(request.domains.toSorted()).toEqual([...statutoryReviewDomains].sort());
});
