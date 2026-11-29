import { describe, expect, it, vi } from "vitest";

// The seed module imports the database handle; this seam only reads the
// exported preset data, so the handle is replaced to keep the pool untouched.
vi.mock("@/db", () => ({ db: {} }));

const { workPolicyPresetsData } = await import("./work-policy-presets");

describe("German Labor Law (ArbZG) preset", () => {
	const description = workPolicyPresetsData.find((p) => p.countryCode === "DE")?.description;

	it("does not describe a 48-hour weekly value", () => {
		expect(description).toBeDefined();
		expect(description).not.toMatch(/48/);
	});

	it("states the statutory average of 8h per working day and its reference period", () => {
		expect(description).toMatch(/8h per working day/);
		expect(description).toMatch(/on average over 6 calendar months or 24 weeks/);
	});

	it("states the 10h daily ceiling with compensating time", () => {
		expect(description).toMatch(/10h\/day with compensating time/);
	});
});

describe("German Labor Law (ArbZG) preset limits", () => {
	const preset = workPolicyPresetsData.find((p) => p.countryCode === "DE");

	it("has no weekly cap, because § 3 ArbZG sets an average rather than a weekly maximum", () => {
		expect(preset?.maxWeeklyMinutes).toBeNull();
	});

	it("keeps the 10-hour daily maximum", () => {
		expect(preset?.maxDailyMinutes).toBe(600);
	});
});

describe("other countries' presets", () => {
	it("keep their weekly caps", () => {
		const weekly = Object.fromEntries(
			workPolicyPresetsData
				.filter((p) => p.countryCode !== "DE")
				.map((p) => [p.countryCode, p.maxWeeklyMinutes]),
		);
		expect(weekly).toEqual({ EU: 2880, FR: 2640, GB: 2880, CH: 2700, AT: 3000 });
	});
});
