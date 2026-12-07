/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

const mocks = vi.hoisted(() => ({
	listStatutoryReviewsAction: vi.fn(),
	acknowledgeOnCallShortNoticeAction: vi.fn(),
	acknowledgeOnCallOutsideFrameAction: vi.fn(),
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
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

vi.mock("sonner", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/navigation", () => ({
	Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
		<a href={href}>{children}</a>
	),
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: mocks.listStatutoryAcknowledgementHistoryAction,
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/on-call-actions", () => ({
	acknowledgeOnCallShortNoticeAction: mocks.acknowledgeOnCallShortNoticeAction,
	acknowledgeOnCallOutsideFrameAction: mocks.acknowledgeOnCallOutsideFrameAction,
}));

const { OnCallReviewsSection } = await import("./on-call-reviews-section");
const { statutoryReviewInboxQueryKeys } = await import("./statutory-review-query-keys");

type OnCallItem = StatutoryReviewItemWith<"on_call_finding">;

/** A published call with one full day's notice, as the review inbox lists it. */
function shortNotice(employeeName: string, shiftId: string, fingerprint: string): OnCallItem {
	return {
		id: `finding-${shiftId}`,
		reviewDomain: "on_call",
		domain: "on_call",
		employeeId: `${employeeName}-id`,
		employeeName,
		kind: "on_call_short_notice",
		severity: "warning",
		subjectKey: `shift:${shiftId}`,
		periodStart: "2026-11-25",
		periodEnd: "2026-11-26",
		legalReference: "§ 12 Abs. 3 TzBfG",
		acknowledgementKind: "on_call_short_notice_agreement",
		acknowledgementStatus: "none",
		acknowledgeable: true,
		listed: "review",
		inputFingerprint: fingerprint,
		detail: {
			type: "on_call_finding",
			agreement: { findingKind: "on_call_short_notice", target: { shiftId } },
			figures: { used: { unit: "days", value: 1 }, limit: { unit: "days", value: 4 } },
			terms: null,
			call: null,
			documentedReason: null,
		},
	};
}

/** A call 90 minutes outside the frame, on the same shift as `shortNotice`. */
function outsideFrame(employeeName: string, shiftId: string, fingerprint: string): OnCallItem {
	const item = shortNotice(employeeName, shiftId, fingerprint);
	return {
		...item,
		id: `finding-frame-${shiftId}`,
		kind: "on_call_outside_frame",
		acknowledgementKind: "on_call_outside_frame_agreement",
		detail: {
			...item.detail,
			agreement: { findingKind: "on_call_outside_frame", target: { shiftId } },
			figures: { used: { unit: "minutes", value: 90 }, limit: { unit: "minutes", value: 0 } },
		},
	};
}

/** The same call as a draft, which announces nothing: not acknowledgeable. */
function draftOf(item: OnCallItem): OnCallItem {
	return {
		...item,
		acknowledgementKind: null,
		acknowledgementStatus: null,
		acknowledgeable: false,
	};
}

/** The notice of terms with no frame recorded, judged in a window that moves every day. */
function frameUnrecorded(
	historyId: string,
	validFrom: string,
	validUntil: string | null,
): OnCallItem {
	const item = draftOf(shortNotice("Cem", historyId, "v1:n"));
	return {
		...item,
		id: `finding-${historyId}`,
		kind: "on_call_frame_unrecorded",
		severity: "info",
		subjectKey: `terms:${historyId}`,
		periodStart: "2026-10-28",
		periodEnd: "2026-12-24",
		detail: {
			...item.detail,
			agreement: null,
			figures: {},
			terms: { validFrom, validUntil },
		},
	};
}

/** What the page action lists from now on. */
const list = (...items: OnCallItem[]) =>
	mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage(items));

describe("OnCallReviewsSection (#1992)", () => {
	afterEach(cleanup);
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("never shows one organization's cached findings under another", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		list(shortNotice("Alice", "11111111-1111-4111-8111-111111111111", "v1:a"));
		const view = render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);
		expect(await screen.findByText("Alice")).toBeTruthy();

		list(shortNotice("Bob", "22222222-2222-4222-8222-222222222222", "v1:b"));
		view.rerender(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-b" />
			</QueryClientProvider>,
		);

		expect(await screen.findByText("Bob")).toBeTruthy();
		expect(screen.queryByText("Alice")).toBeNull();
		expect(mocks.listStatutoryReviewsAction).toHaveBeenCalledTimes(2);
	});

	it("documents the agreement for the finding the admin was shown", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const shiftId = "11111111-1111-4111-8111-111111111111";
		list(shortNotice("Alice", shiftId, "v1:shown"));
		mocks.acknowledgeOnCallShortNoticeAction.mockResolvedValue({
			success: true,
			data: { id: "ack", acknowledgedAt: "2026-11-23T10:00:00Z" },
		});
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		fireEvent.change(await screen.findByRole("textbox"), {
			target: { value: "Agreed by phone" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Document agreement" }));

		await waitFor(() =>
			expect(mocks.acknowledgeOnCallShortNoticeAction).toHaveBeenCalledWith({
				shiftId,
				expectedFingerprint: "v1:shown",
				reason: "Agreed by phone",
			}),
		);
	});

	it("takes 2000 characters of agreement once trimmed, refusing more inline (#2219)", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		list(shortNotice("Alice", "11111111-1111-4111-8111-111111111111", "v1:shown"));
		mocks.acknowledgeOnCallShortNoticeAction.mockResolvedValue({
			success: true,
			data: { id: "ack", acknowledgedAt: "2026-11-23T10:00:00Z" },
		});
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		await expectStatutoryFreeTextLimits({
			reason: await screen.findByRole("textbox"),
			submit: () => fireEvent.click(screen.getByRole("button", { name: "Document agreement" })),
			action: mocks.acknowledgeOnCallShortNoticeAction,
		});
	});

	it("offers no agreement for a draft call, which announces nothing yet", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const draft = shortNotice("Alice", "11111111-1111-4111-8111-111111111111", "v1:draft");
		list(draftOf(draft));
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		expect(
			await screen.findByText(
				"Not published yet. Publish the shift before documenting the employee's agreement.",
			),
		).toBeTruthy();
		expect(screen.queryByRole("textbox")).toBeNull();
		expect(screen.queryByRole("button", { name: "Document agreement" })).toBeNull();
	});

	it("records the employee's agreement to a call outside the frame, apart from its short notice (#2134)", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const shiftId = "11111111-1111-4111-8111-111111111111";
		list(shortNotice("Alice", shiftId, "v1:notice"), outsideFrame("Alice", shiftId, "v1:frame"));
		mocks.acknowledgeOnCallOutsideFrameAction.mockResolvedValue({
			success: true,
			data: { id: "ack", acknowledgedAt: "2026-11-23T10:00:00Z" },
		});
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		fireEvent.change(await screen.findByRole("textbox", { name: /outside the time frame/ }), {
			target: { value: "Offered to stay" },
		});
		expect(
			screen.getByText(/Confirming the warning when publishing does not record this agreement/),
		).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Record employee agreement" }));

		await waitFor(() =>
			expect(mocks.acknowledgeOnCallOutsideFrameAction).toHaveBeenCalledWith({
				shiftId,
				expectedFingerprint: "v1:frame",
				reason: "Offered to stay",
			}),
		);
		expect(mocks.acknowledgeOnCallShortNoticeAction).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(mocks.toastSuccess).toHaveBeenCalledWith("Employee agreement recorded"),
		);
	});

	it("drops an unsent reason when the call it was typed for changes", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const shiftId = "11111111-1111-4111-8111-111111111111";
		const show = (fingerprint: string) => list(outsideFrame("Alice", shiftId, fingerprint));
		show("v1:first");
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);
		const reason = () => screen.getByRole<HTMLTextAreaElement>("textbox");
		await screen.findByRole("textbox");
		fireEvent.change(reason(), { target: { value: "Agreed to 18:00" } });

		// A refresh of the same call keeps what was typed.
		await client.refetchQueries();
		expect(reason().value).toBe("Agreed to 18:00");

		show("v1:moved");
		await client.refetchQueries();
		await waitFor(() => expect(reason().value).toBe(""));
		fireEvent.click(screen.getByRole("button", { name: "Record employee agreement" }));
		expect(
			await screen.findByText("Describe how the employee agreed to work outside the time frame."),
		).toBeTruthy();
		expect(mocks.acknowledgeOnCallOutsideFrameAction).not.toHaveBeenCalled();
	});

	it("tells two calls on one day apart by their times in the organization's timezone", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const call = (shiftId: string, start: string, end: string): OnCallItem => {
			const item = outsideFrame("Alice", shiftId, `v1:${shiftId}`);
			return {
				...item,
				detail: { ...item.detail, call: { start, end, timezone: "Pacific/Auckland" } },
			};
		};
		list(
			// 25 November in Auckland (UTC+13): 06:00–09:30, and 22:00 to 02:00 on the 26th.
			call("a", "2026-11-24T17:00:00Z", "2026-11-24T20:30:00Z"),
			call("b", "2026-11-25T09:00:00Z", "2026-11-25T13:00:00Z"),
		);
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		expect(await screen.findByText(/^Call 06:00 – 09:30 \(Pacific\/Auckland\)$/)).toBeTruthy();
		expect(
			screen.getByText(/^Call Nov 25, 2026, 22:00 – Nov 26, 2026, 02:00 \(Pacific\/Auckland\)$/),
		).toBeTruthy();
	});

	it("asks for the reason before recording an agreement to a call outside the frame", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		list(outsideFrame("Alice", "11111111-1111-4111-8111-111111111111", "v1:frame"));
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		fireEvent.click(await screen.findByRole("button", { name: "Record employee agreement" }));
		expect(
			await screen.findByText("Describe how the employee agreed to work outside the time frame."),
		).toBeTruthy();
		expect(mocks.acknowledgeOnCallOutsideFrameAction).not.toHaveBeenCalled();
	});

	it("offers no agreement for a draft outside the frame", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const draft = outsideFrame("Alice", "11111111-1111-4111-8111-111111111111", "v1:draft");
		list(draftOf(draft));
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		expect(await screen.findByText(/^If called as planned/)).toBeTruthy();
		expect(screen.getByText(/^Not published yet\./)).toBeTruthy();
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("names the terms that need a frame by their own dates, not the moving review window (#2133)", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		list(
			frameUnrecorded("h1", "2025-01-01", "2026-11-16"),
			frameUnrecorded("h2", "2026-11-16", null),
		);
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		// The stored end is exclusive: the first terms applied through 15 November.
		expect(await screen.findByText(/^Terms Jan 1, 2025\s–\sNov 15, 2026$/)).toBeTruthy();
		expect(screen.getByText("Terms from Nov 16, 2026")).toBeTruthy();
		expect(screen.queryByText(/Oct 28, 2026/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Document agreement" })).toBeNull();
	});

	it("honours Show resolved and highlights an agreement invalidated by a changed shift, with its history", async () => {
		const documented = shortNotice("Alice", "11111111-1111-4111-8111-111111111111", "v1:a");
		const changed = shortNotice("Bob", "22222222-2222-4222-8222-222222222222", "v1:b2");
		const stale: OnCallItem = { ...changed, acknowledgementStatus: "stale" };
		const resolved: OnCallItem = {
			...documented,
			acknowledgementStatus: "current",
			detail: { ...documented.detail, documentedReason: "Agreed by phone" },
		};
		mocks.listStatutoryReviewsAction.mockImplementation((request) =>
			reviewInboxPage(request.includeResolved ? [resolved, stale] : [stale])(request),
		);
		mocks.listStatutoryAcknowledgementHistoryAction.mockResolvedValue({
			success: true,
			data: {
				// The organization's zone, not the viewer's: 09:15 UTC is 22:15 in Auckland.
				timezone: "Pacific/Auckland",
				entries: [
					{
						id: "ack-1",
						acknowledgedAt: new Date("2026-11-20T09:15:00Z"),
						acknowledgedBy: "u1",
						acknowledgedByName: "Hanna Admin",
						reason: "Agreed by phone",
						legalNote: "§ 12 Abs. 3 TzBfG",
						state: "stale",
					},
				],
			},
		});
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const view = render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		expect(await screen.findByText("Bob")).toBeTruthy();
		expect(screen.queryByText("Alice")).toBeNull();
		const bob = screen.getByText("Bob").closest("li");
		expect(bob?.className).toMatch(/border-warning/);

		fireEvent.click(screen.getByRole("button", { name: "Acknowledgement history" }));
		expect(await screen.findByText("Hanna Admin")).toBeTruthy();
		expect(screen.getByText("Reason: Agreed by phone")).toBeTruthy();
		expect(screen.getByText("Legal note: § 12 Abs. 3 TzBfG")).toBeTruthy();
		expect(screen.getByText("Invalidated")).toBeTruthy();
		expect(screen.getByText(/10:15/).tagName).toBe("TIME");
		expect(mocks.listStatutoryAcknowledgementHistoryAction).toHaveBeenCalledWith({
			employeeId: "Bob-id",
			acknowledgementKind: "on_call_short_notice_agreement",
			findingKind: "on_call_short_notice",
			subjectKey: "shift:22222222-2222-4222-8222-222222222222",
			currentInputFingerprint: "v1:b2",
			currentStatus: "stale",
		});

		view.rerender(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" includeResolved />
			</QueryClientProvider>,
		);
		expect(await screen.findByText("Agreement documented: Agreed by phone")).toBeTruthy();
		expect(screen.getByText("Alice")).toBeTruthy();
		// Only Bob's changed call still takes an agreement.
		expect(screen.getAllByRole("button", { name: "Document agreement" })).toHaveLength(1);
	});

	it("refetches only its own domain after an agreement is documented", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const minijob = statutoryReviewInboxQueryKeys.read("org-a", "minijob", false);
		client.setQueryData(minijob, []);
		list(shortNotice("Alice", "11111111-1111-4111-8111-111111111111", "v1:shown"));
		mocks.acknowledgeOnCallShortNoticeAction.mockResolvedValue({
			success: true,
			data: { id: "ack", acknowledgedAt: "2026-11-23T10:00:00Z" },
		});
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);
		fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Agreed by phone" } });
		list();
		fireEvent.click(screen.getByRole("button", { name: "Document agreement" }));

		await waitFor(() => expect(screen.queryByText("Alice")).toBeNull());
		const onCallOnly = { domains: ["on_call"], includeResolved: false };
		expect(mocks.listStatutoryReviewsAction.mock.calls).toEqual([[onCallOnly], [onCallOnly]]);
		expect(client.getQueryState(minijob)?.isInvalidated).toBe(false);
	});

	it("offers no form for a published call the write would refuse", async () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		list({
			...shortNotice("Alice", "11111111-1111-4111-8111-111111111111", "v1:a"),
			acknowledgeable: false,
		});
		render(
			<QueryClientProvider client={client}>
				<OnCallReviewsSection organizationId="org-a" />
			</QueryClientProvider>,
		);

		expect(await screen.findByText("Alice")).toBeTruthy();
		expect(screen.queryByRole("textbox")).toBeNull();
	});
});
