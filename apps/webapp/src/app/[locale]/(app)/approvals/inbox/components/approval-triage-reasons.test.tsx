/* @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { summaryField } from "@/components/approvals/use-approval-inbox-text";
import { loadComplianceExceptionInboxItems } from "@/lib/approvals/inbox/compliance-exception-inbox";
import type { CanonicalInboxReadDatabase } from "@/lib/approvals/inbox/canonical-inbox-read";
import type { ApprovalInboxTriage } from "@/lib/approvals/inbox/types";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { ApprovalTriageReasons } from "./approval-triage-reasons";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/notifications/compliance-triggers", () => ({
	onComplianceExceptionApproved: vi.fn(),
	onComplianceExceptionRejected: vi.fn(),
}));
vi.mock("@/navigation", () => ({
	Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
		<a href={href}>{children}</a>
	),
}));
vi.mock("next-intl", () => ({ useLocale: () => "de" }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (key: string, fallback: string, params?: Record<string, unknown>) => {
			const translations: Record<string, string> = {
				"approvals:triage.reasons.needs_review": "Manuelle Prüfung erforderlich.",
				"approvals:triage.facts.originalAt": "Ursprünglicher Zeitpunkt",
				"approvals:triage.facts.originalLocalDate": "Ursprüngliches Datum",
				"approvals:triage.facts.endpoint": "Zeitpunkt",
				"approvals:triage.values.clock_in": "Einstempeln",
				"approvals:triage.facts.limitation": "Prüfgrenze",
				"approvals:triage.values.endpoint_capture_unverified":
					"Erfasster Zeitpunkt nicht bestätigt",
			};
			return (translations[key] ?? fallback).replace(
				/\{(\w+)\}/g,
				(match, name) =>
					params?.[name] === undefined ? match : String(params[name]),
			);
		},
	}),
}));
it("localizes domain facts and captured local endpoints while hiding internal identifiers and codes", () => {
	render(
		<ApprovalTriageReasons
			triage={{
				priority: "normal",
				riskLevel: "high",
				riskReasons: ["event_local_date_changed"],
				fastLaneGroup: null,
				isPayrollRelevant: false,
				explanation: "",
				reasons: [
					{
						code: "event_local_date_changed",
						riskLevel: "high",
						text: {
							key: "approvals:triage.test.changed",
							fallback: "Date changed.",
						},
						facts: {
							endpoint: "clock_in",
							originalAt: "2026-10-19T07:00:00Z",
							originalOffsetMinutes: 120,
							originalLocalDate: "2026-10-19",
							limitation: "endpoint_capture_unverified",
							sourceId: "private-source-123",
							subareaId: "internal-area-456",
							originalValue: "internal-category-789",
						},
					},
				],
			}}
		/>,
	);
	expect(screen.getByText("Zeitpunkt: Einstempeln")).toBeTruthy();
	expect(
		screen.getByText(/Ursprünglicher Zeitpunkt:.*09:00.*UTC\+02:00/),
	).toBeTruthy();
	expect(screen.getByText("Ursprüngliches Datum: 19.10.2026")).toBeTruthy();
	expect(
		screen.getByText("Prüfgrenze: Erfasster Zeitpunkt nicht bestätigt"),
	).toBeTruthy();
	expect(document.body.textContent).not.toMatch(
		/private-source|internal-area|internal-category|clock_in|endpoint_capture_unverified|originalLocalDate/,
	);
});

it("explains a compliance exception's review in the reader's language, and shows its reason as written (#1977)", async () => {
	const database = {
		execute: async () => ({
			rows: [
				{
					id: "6f9d3c1e-0000-4000-8000-000000000001",
					organizationId: "org-1",
					employeeId: "employee-1",
					exceptionType: "rest_period",
					status: "pending",
					reason: "Inventur läuft länger",
					plannedDurationMinutes: 90,
					validFrom: "2026-03-10T08:00:00Z",
					validUntil: "2026-03-11T08:00:00Z",
					createdAt: "2026-03-10T08:00:00Z",
					approvedAt: null,
					rejectedAt: null,
					rejectionReason: null,
					teamId: null,
					userName: "Avery Employee",
					userEmail: "avery@example.com",
					userImage: null,
					approverName: null,
					totalCount: 1,
				},
			],
		}),
	} as unknown as CanonicalInboxReadDatabase;
	const [item] = await loadComplianceExceptionInboxItems({
		organizationId: "org-1",
		scope: { kind: "organization" },
		status: "pending",
		now: parseInstant("2026-03-10T12:00:00Z"),
		database,
	});
	if (!item) throw new Error("expected the exception");

	render(<ApprovalTriageReasons triage={item.triage} />);

	expect(screen.getByText("Manuelle Prüfung erforderlich.")).toBeTruthy();
	expect(document.body.textContent).not.toContain("Needs manual review.");
	expect(summaryField(item.summary, "detail")).toBe("Inventur läuft länger");
});

describe("staffing shortages of an absence request (#2275)", () => {
	const shortage = {
		date: "2026-10-23",
		shiftDate: "2026-10-23",
		startTime: "14:00",
		endTime: "16:00",
		subareaId: "internal-area-456",
		subareaName: "Empfang",
		staffCount: 2,
		minimumStaffCount: 3,
	};
	const triage = (
		facts: Record<string, string | number | boolean | null>[],
		requestKind: "absence" | "absence_change" = "absence",
	): ApprovalInboxTriage => ({
		requestKind,
		priority: "normal",
		riskLevel: "high",
		riskReasons: ["staffing_shortfall"],
		fastLaneGroup: null,
		isPayrollRelevant: false,
		explanation: "",
		reasons: [
			{
				code: "staffing_shortfall",
				riskLevel: "high",
				text: { key: "approvals:triage.test.change", fallback: "After the proposed change." },
				facts: facts[0],
				supportingFacts: facts,
			},
		],
	});

	it("shows every understaffed interval with its area and headcounts, and no link by default", () => {
		render(
			<ApprovalTriageReasons
				triage={triage([
					shortage,
					{ ...shortage, date: "2026-10-24", startTime: "01:00", endTime: "03:00" },
				])}
			/>,
		);
		expect(screen.getByText("23. Okt. 2026 · Empfang")).toBeTruthy();
		expect(screen.getByText("Freitag, 14:00–16:00 · 2 available · 3 required")).toBeTruthy();
		expect(screen.getByText("Samstag, 01:00–03:00 · 2 available · 3 required")).toBeTruthy();
		expect(screen.queryByRole("link")).toBeNull();
		expect(document.body.textContent).not.toContain("internal-area");
	});

	it("keeps the organization's day and hours for a viewer in another time zone", () => {
		vi.stubEnv("TZ", "America/Los_Angeles");
		try {
			render(
				<ApprovalTriageReasons
					triage={triage([
						{ ...shortage, date: "2026-10-24", startTime: "01:00", endTime: "03:00" },
					])}
				/>,
			);
			expect(screen.getByText("24. Okt. 2026 · Empfang")).toBeTruthy();
			expect(screen.getByText("Samstag, 01:00–03:00 · 2 available · 3 required")).toBeTruthy();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("links the affected shift from a planner's response", () => {
		const shiftHref = "/scheduling?employeeId=subject&date=2026-10-23";
		render(<ApprovalTriageReasons triage={triage([{ ...shortage, shiftHref }])} />);
		expect(screen.getByRole("link", { name: "Open affected shift" }).getAttribute("href")).toBe(
			shiftHref,
		);
	});

	it("keeps an absence change's own explanation", () => {
		render(<ApprovalTriageReasons triage={triage([shortage], "absence_change")} />);
		expect(screen.getByText("After the proposed change.")).toBeTruthy();
	});
});
