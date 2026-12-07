/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import type { YouthSectorExceptionDetail } from "@/lib/statutory/youth/sector-exception-review";
import { section14Permissions } from "@/lib/statutory/youth/section-14-permissions";
import { createTestTolgee } from "@/test/render-with-translations";
import deCatalog from "../../../../messages/settings/workPolicies/de.json";
import enCatalog from "../../../../messages/settings/workPolicies/en.json";
import { expectStatutoryFreeTextLimits } from "./statutory-free-text-limits.test-utils";
import { reviewInboxPage } from "./statutory-review-inbox.test-utils";

const mocks = vi.hoisted(() => ({
	listStatutoryReviewsAction: vi.fn(),
	acknowledgeYouthSectorExceptionAction: vi.fn(),
	listStatutoryAcknowledgementHistoryAction: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/statutory-review-actions", () => ({
	listStatutoryAcknowledgementHistoryAction: mocks.listStatutoryAcknowledgementHistoryAction,
	listStatutoryReviewsAction: mocks.listStatutoryReviewsAction,
}));

vi.mock("sonner", () => ({
	toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/app/[locale]/(app)/settings/contracts/youth-sector-exception-actions", () => ({
	acknowledgeYouthSectorExceptionAction: mocks.acknowledgeYouthSectorExceptionAction,
}));

const { YouthSectorExceptionsSection } = await import("./youth-sector-exceptions-section");
const { youthSectorExceptionRefusals } = await import("./youth-sector-exception-refusals");

/** `{ a: { b: "x" } }` → `{ "a.b": "x" }`, the keys the section asks for. */
function flatten(value: unknown, prefix = ""): Record<string, string> {
	if (typeof value === "string") return { [prefix]: value };
	return Object.entries(value as Record<string, unknown>).reduce<Record<string, string>>(
		(all, [key, child]) => Object.assign(all, flatten(child, prefix ? `${prefix}.${key}` : key)),
		{},
	);
}

const de = flatten(deCatalog);
const en = flatten(enCatalog);

type SectorExceptionItem = StatutoryReviewItemWith<"jarbschg_sector_exception">;

/** A sector exception of `kind` on 7 March 2027, as the review inbox lists it. */
function exceptionOf(
	kind: YouthSectorExceptionDetail["target"]["findingKind"],
	legalReference: string,
	used: YouthSectorExceptionDetail["used"] = null,
): SectorExceptionItem {
	const target = {
		employeeId: "11111111-1111-4111-8111-111111111111",
		findingKind: kind,
		subjectKey: "shift:s1",
		periodStart: "2027-03-07",
	};
	return {
		id: `${kind}:e1:shift:s1`,
		reviewDomain: "youth_apprentice",
		domain: "youth_protection",
		employeeId: target.employeeId,
		employeeName: "Mia Klein",
		kind,
		severity: "critical",
		subjectKey: target.subjectKey,
		periodStart: target.periodStart,
		periodEnd: "2027-03-08",
		legalReference,
		acknowledgementKind: "jarbschg_sector_exception",
		acknowledgementStatus: "none",
		acknowledgeable: true,
		listed: "review",
		inputFingerprint: "v1:shown",
		detail: { type: "jarbschg_sector_exception", target, used },
	};
}

const finding = exceptionOf("jarbschg_sunday_work", "§ 17 JArbSchG");
const night = exceptionOf("jarbschg_night_work", "§ 14 JArbSchG", { unit: "minutes", value: 90 });
const shiftSpan = exceptionOf("jarbschg_shift_span", "§ 12 JArbSchG", {
	unit: "minutes",
	value: 630,
});

function show(locale = "de", shown: SectorExceptionItem = finding) {
	mocks.listStatutoryReviewsAction.mockImplementation(reviewInboxPage([shown]));
	return renderSection(locale);
}

function renderSection(locale = "en") {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<TolgeeProvider tolgee={createTestTolgee(locale, locale === "de" ? de : {})}>
			<QueryClientProvider client={client}>
				<YouthSectorExceptionsSection organizationId="org" />
			</QueryClientProvider>
		</TolgeeProvider>,
	);
}

describe("YouthSectorExceptionsSection (#1993)", () => {
	afterEach(cleanup);
	beforeEach(() => vi.clearAllMocks());

	it("offers the form exactly while the finding is acknowledgeable and undocumented", async () => {
		const form = () => screen.queryByRole("button", { name: "Record sector exception…" });
		show("en");
		await screen.findByText("Mia Klein");
		expect(form()).toBeTruthy();
		cleanup();

		show("en", { ...finding, acknowledgeable: false });
		await screen.findByText("Mia Klein");
		expect(form()).toBeNull();
		cleanup();

		show("en", { ...finding, acknowledgementStatus: "current" });
		await screen.findByText("Mia Klein");
		expect(form()).toBeNull();
	});

	it.each(["unavailable", "unpresented"] as const)(
		"says the findings could not be loaded when the domain is %s",
		async (state) => {
			mocks.listStatutoryReviewsAction.mockImplementation(
				reviewInboxPage([], { [state]: ["youth_apprentice"] }),
			);
			renderSection();

			expect(await screen.findByText("Could not load youth protection findings.")).toBeTruthy();
		},
	);

	it("writes the finding's day the way German readers do", async () => {
		show();

		expect(await screen.findByText("7. März 2027")).toBeTruthy();
		expect(screen.queryByText("2027-03-07")).toBeNull();
	});

	it("names a § 12 shift span of up to 11 h as a sector exception, in German", async () => {
		show("de", shiftSpan);

		const label = de["settings.contracts.reviews.youth.kind.shiftSpan"];
		expect(label).toBeTruthy();
		expect(label).not.toBe(en["settings.contracts.reviews.youth.kind.shiftSpan"]);
		expect(await screen.findByText(label)).toBeTruthy();
	});

	it("shows a § 12 finding's minutes as its shift span, not as night minutes", async () => {
		show("en", shiftSpan);

		expect(await screen.findByText("630 min shift span")).toBeTruthy();
		expect(screen.queryByText("630 min at night")).toBeNull();
	});

	it("keeps a night finding's minutes at night", async () => {
		show("en", night);

		expect(await screen.findByText("90 min at night")).toBeTruthy();
	});

	it("says what recording a night-work exception confirms, § 14 Abs. 4 included, in German", async () => {
		show("de", night);

		fireEvent.click(
			await screen.findByRole("button", {
				name: de["settings.contracts.reviews.youth.acknowledge"],
			}),
		);
		const key = "settings.contracts.reviews.youth.nightConfirmsPermission";
		expect(en[key]).toContain("§ 14 Abs. 4");
		expect(en[key]).toContain("§ 5 Abs. 4");
		expect(de[key]).toBeTruthy();
		expect(de[key]).not.toBe(en[key]);
		expect(screen.getByText(de[key])).toBeTruthy();
	});

	it("shows no night-work confirmation or § 14 permission for a Sunday exception", async () => {
		mocks.acknowledgeYouthSectorExceptionAction.mockResolvedValue({
			success: true,
			data: { id: "a1", acknowledgedAt: new Date() },
		});
		show("en");

		fireEvent.click(await screen.findByRole("button", { name: "Record sector exception…" }));
		expect(screen.queryByText(/§ 14 Abs\. 4/)).toBeNull();
		expect(screen.queryByRole("combobox")).toBeNull();
		fireEvent.change(screen.getByLabelText("Why does a sector exception apply?"), {
			target: { value: "Retail: § 17 Abs. 2 Nr. 6" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Record sector exception" }));

		await waitFor(() =>
			expect(mocks.acknowledgeYouthSectorExceptionAction).toHaveBeenCalledWith(
				expect.objectContaining({ findingKind: "jarbschg_sunday_work", section14Permission: null }),
			),
		);
	});

	it("asks which § 14 permission night work rests on, from the eight of § 14, before recording it (#2221)", async () => {
		mocks.acknowledgeYouthSectorExceptionAction.mockResolvedValue({
			success: true,
			data: { id: "a1", acknowledgedAt: new Date() },
		});
		show("en", night);

		fireEvent.click(await screen.findByRole("button", { name: "Record sector exception…" }));
		fireEvent.change(screen.getByLabelText("Why does a sector exception apply?"), {
			target: { value: "Our restaurant kitchen closes at 22:00" },
		});
		const submit = screen.getByRole("button", { name: "Record sector exception" });
		fireEvent.click(submit);

		const permission = screen.getByRole("combobox", {
			name: "Which permission of § 14 JArbSchG applies?",
		});
		await waitFor(() => expect(permission.getAttribute("aria-invalid")).toBe("true"));
		expect(
			screen.getByText("Choose the permission of § 14 JArbSchG the night work rests on."),
		).toBeTruthy();
		expect(mocks.acknowledgeYouthSectorExceptionAction).not.toHaveBeenCalled();

		fireEvent.click(permission);
		const options = await screen.findAllByRole("option");
		expect(options.map((option) => option.textContent)).toEqual([
			"Hospitality and fairgrounds: until 22:00, from 16 (Abs. 2 Nr. 1)",
			"Multi-shift operations: until 23:00, from 16 (Abs. 2 Nr. 2)",
			"Agriculture: from 05:00 or until 21:00, from 16 (Abs. 2 Nr. 3)",
			"Bakeries and pastry shops: from 05:00, from 16 (Abs. 2 Nr. 4)",
			"Bakeries: from 04:00, from 17 (Abs. 3)",
			"Usual working time ends after 20:00 for transport reasons: until 21:00, from 15, after notifying the supervisory authority, where it spares the minor unnecessary waiting (Abs. 5 S. 1)",
			"Multi-shift operations: from 05:30 or until 23:30, from 16, after notifying the supervisory authority, where it spares the minor unnecessary waiting (Abs. 5 S. 2)",
			"Workplace with extraordinary heat, in the warm season: from 05:00, from 15 (Abs. 6)",
		]);
		fireEvent.click(screen.getByRole("option", { name: /\(Abs\. 2 Nr\. 1\)$/ }));
		fireEvent.click(submit);

		await waitFor(() =>
			expect(mocks.acknowledgeYouthSectorExceptionAction).toHaveBeenCalledWith({
				employeeId: night.employeeId,
				findingKind: "jarbschg_night_work",
				subjectKey: night.subjectKey,
				periodStart: night.periodStart,
				expectedFingerprint: night.inputFingerprint,
				reason: "Our restaurant kitchen closes at 22:00",
				legalNote: null,
				section14Permission: "abs_2_nr_1",
			}),
		);
	});

	it("has a German text for every § 14 permission and for asking for one", () => {
		const keys = [
			...section14Permissions.map(
				(permission) => `settings.contracts.reviews.youth.section14Permission.${permission}`,
			),
			"settings.contracts.reviews.youth.section14PermissionLabel",
			"settings.contracts.reviews.youth.section14PermissionPlaceholder",
			"settings.contracts.reviews.youth.section14PermissionRequired",
			"settings.contracts.reviews.history.section14Permission",
		];
		for (const key of keys) {
			expect(en[key], key).toBeTruthy();
			expect(de[key], key).toBeTruthy();
			expect(de[key], key).not.toBe(en[key]);
		}
		expect(en["settings.contracts.reviews.youth.nightConfirms"]).toBeUndefined();
	});

	it("names in the acknowledgement history the § 14 permission recorded, and none for older ones", async () => {
		mocks.listStatutoryAcknowledgementHistoryAction.mockResolvedValue({
			success: true,
			data: {
				timezone: "Europe/Berlin",
				entries: [
					{
						id: "h2",
						acknowledgedAt: new Date("2027-03-02T09:00:00Z"),
						acknowledgedBy: "u1",
						acknowledgedByName: "Admin",
						reason: "Bakery",
						legalNote: null,
						section14Permission: "abs_3",
						state: "current",
					},
					{
						id: "h1",
						acknowledgedAt: new Date("2027-03-01T09:00:00Z"),
						acknowledgedBy: "u1",
						acknowledgedByName: "Admin",
						reason: "Recorded before the permission was asked",
						legalNote: null,
						section14Permission: null,
						state: "superseded",
					},
				],
			},
		});
		show("en", { ...night, acknowledgementStatus: "current" });

		fireEvent.click(await screen.findByRole("button", { name: "Acknowledgement history" }));

		expect(
			await screen.findByText("§ 14 JArbSchG permission: Bakeries: from 04:00, from 17 (Abs. 3)"),
		).toBeTruthy();
		expect(screen.getAllByText(/^§ 14 JArbSchG permission:/)).toHaveLength(1);
	});

	it("has a German text for the shift span figure", () => {
		const key = "settings.contracts.reviews.youth.shiftSpanMinutes";
		expect(en[key]).toBe("{minutes} min shift span");
		expect(de[key]).toBeTruthy();
		expect(de[key]).not.toBe(en[key]);
	});

	it("takes 2000 characters of reason and legal basis once trimmed, refusing more inline (#2219)", async () => {
		mocks.acknowledgeYouthSectorExceptionAction.mockResolvedValue({
			success: true,
			data: { id: "a1", acknowledgedAt: new Date() },
		});
		show("en");

		fireEvent.click(await screen.findByRole("button", { name: "Record sector exception…" }));
		await expectStatutoryFreeTextLimits({
			reason: screen.getByLabelText("Why does a sector exception apply?"),
			legalNote: screen.getByLabelText(/^Legal basis \(optional\)/),
			submit: () =>
				fireEvent.click(screen.getByRole("button", { name: "Record sector exception" })),
			action: mocks.acknowledgeYouthSectorExceptionAction,
		});
	});

	it("words a refused acknowledgement in German, not with the server's English text", async () => {
		mocks.acknowledgeYouthSectorExceptionAction.mockResolvedValue({
			success: false,
			error: "The finding changed since it was shown; review it again",
			code: "ValidationError",
			refusal: "statutory_finding_changed",
		});
		show();

		fireEvent.click(
			await screen.findByRole("button", {
				name: de["settings.contracts.reviews.youth.acknowledge"],
			}),
		);
		fireEvent.change(screen.getByLabelText(de["settings.contracts.reviews.youth.reason"]), {
			target: { value: "Gastronomie, § 17 Abs. 2 Nr. 6" },
		});
		fireEvent.click(
			screen.getByRole("button", { name: de["settings.contracts.reviews.youth.confirm"] }),
		);

		await waitFor(() =>
			expect(mocks.toastError).toHaveBeenCalledWith(
				de["settings.contracts.reviews.youth.refusal.changed"],
			),
		);
		expect(de["settings.contracts.reviews.youth.refusal.changed"]).not.toBe(
			en["settings.contracts.reviews.youth.refusal.changed"],
		);
	});

	it("has an English and a German text for every refusal", () => {
		for (const message of Object.values(youthSectorExceptionRefusals)) {
			if (typeof message === "function") throw new Error("expected a [key, default] tuple");
			const [key, fallback] = message;
			expect(en[key], key).toBe(fallback);
			expect(de[key], key).toBeTruthy();
			expect(de[key], key).not.toBe(en[key]);
		}
	});
});
