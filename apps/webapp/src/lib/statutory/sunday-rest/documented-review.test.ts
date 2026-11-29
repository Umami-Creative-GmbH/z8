import { describe, expect, it } from "vitest";
import type { StatutoryAcknowledgementState } from "../acknowledgements";
import { sundayRestAcknowledgementStatus } from "./documented-review";

const documented = {
	workedSundayDates: ["2026-11-01", "2026-11-08", "2026-11-22"],
	coveredSundays: 52,
	requiredFreeSundays: 15,
};

function staleWith(
	metadata: Record<string, unknown>,
): Extract<StatutoryAcknowledgementState, { status: "stale" | "current" }> {
	return {
		status: "stale",
		latest: {
			id: "ack",
			employeeId: "e",
			kind: "arbzg_sunday_rest_review",
			findingKind: "arbzg_free_sundays_annual",
			subjectKey: "2026",
			inputFingerprint: "v1:old",
			acknowledgedBy: "u",
			acknowledgedAt: new Date("2026-11-18T10:00:00Z"),
			reason: "Reviewed",
			legalNote: null,
			metadata,
		},
	};
}

describe("sundayRestAcknowledgementStatus", () => {
	it("stays current when a documented worked Sunday dropped out", () => {
		expect(
			sundayRestAcknowledgementStatus(
				{ ...documented, workedSundayDates: ["2026-11-01", "2026-11-08"] },
				staleWith(documented),
			),
		).toBe("current");
	});

	it("goes stale on a worked Sunday the review never saw, even when one dropped out", () => {
		expect(
			sundayRestAcknowledgementStatus(
				{ ...documented, workedSundayDates: ["2026-11-01", "2026-11-08", "2026-11-29"] },
				staleWith(documented),
			),
		).toBe("stale");
	});

	it("goes stale when the covered Sundays or the requirement changed", () => {
		expect(
			sundayRestAcknowledgementStatus(
				{ ...documented, coveredSundays: 40 },
				staleWith(documented),
			),
		).toBe("stale");
		expect(
			sundayRestAcknowledgementStatus(
				{ ...documented, requiredFreeSundays: 16 },
				staleWith(documented),
			),
		).toBe("stale");
	});

	it("leaves an acknowledgement recorded without worked dates to its fingerprint", () => {
		expect(
			sundayRestAcknowledgementStatus(documented, staleWith({ workedSundays: 3 })),
		).toBe("stale");
	});

	it("keeps the fingerprint's current and none", () => {
		expect(
			sundayRestAcknowledgementStatus(documented, { status: "none", latest: null }),
		).toBe("none");
		expect(
			sundayRestAcknowledgementStatus(documented, { ...staleWith({}), status: "current" }),
		).toBe("current");
	});
});
