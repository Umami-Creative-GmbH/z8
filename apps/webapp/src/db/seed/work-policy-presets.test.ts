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
