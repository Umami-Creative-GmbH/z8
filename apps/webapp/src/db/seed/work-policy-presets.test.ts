import { describe, expect, it, vi } from "vitest";

// The seed module imports the database handle; this seam only reads the
// exported preset data, so the handle is replaced to keep the pool untouched.
vi.mock("@/db", () => ({ db: {} }));

const { workPolicyPresetsData } = await import("./work-policy-presets");

describe("German Labor Law (ArbZG) preset", () => {
	const preset = workPolicyPresetsData.find((p) => p.countryCode === "DE");

	it("exists as the German preset", () => {
		expect(preset).toBeDefined();
	});

	it("does not present 48h/week as the statutory limit", () => {
		expect(preset?.description).not.toMatch(/max 48h\/week/i);
	});

	it("states the statutory averaged 8h/day rule", () => {
		expect(preset?.description).toMatch(/8h\/day/);
		expect(preset?.description).toMatch(/average/i);
	});

	it("labels the 48h/week value as an optional company rule", () => {
		expect(preset?.description).toMatch(/48h\/week/);
		expect(preset?.description).toMatch(/company rule/i);
		expect(preset?.description).toMatch(/not a statutory/i);
	});

	it("keeps the weekly value unchanged at 48 hours", () => {
		expect(preset?.maxWeeklyMinutes).toBe(2880);
	});
});
