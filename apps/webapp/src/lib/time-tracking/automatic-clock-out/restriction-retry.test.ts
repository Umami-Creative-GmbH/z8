import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { automaticClockOutComplianceEffects } from "../clock-out-effects";

const { logViolation, checkRestrictions } = vi.hoisted(() => ({
	logViolation: vi.fn(),
	checkRestrictions: vi.fn(async () => {
		throw new Error("database unavailable");
	}),
}));

vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { WorkPolicyService } = await import("@/lib/effect/services/work-policy.service");
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		Layer.succeed(WorkPolicyService, {
			checkCompliance: () =>
				Effect.succeed({
					policyId: "policy",
					policyVersionId: "version",
					warnings: [
						{
							type: "max_daily",
							message: "Too long",
							actualValue: 720,
							limitValue: 600,
							severity: "violation",
						},
					],
				}),
			logViolation: (input: unknown) => Effect.sync(() => logViolation(input)),
		} as never),
	);
});
vi.mock("../compliance-totals", () => ({
	readComplianceTotals: async () => ({ dailyMinutes: 720, weeklyMinutes: 720, breakMinutes: 0 }),
}));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn() }) }));
vi.mock("@/lib/statutory/maternity/clock-out", () => ({
	workRestrictionWarningsAfterClockOut: checkRestrictions,
}));

it("keeps the restriction check, which only advises, out of the durable policy check (#2115)", async () => {
	// Its rejection would make the outbox run the step again and log the violation twice.
	const result = await automaticClockOutComplianceEffects.checkCompliance({
		organizationId: "org",
		employeeId: "employee",
		workPeriodId: "period",
		timezone: "UTC",
		work: {
			start: parseInstant("2026-10-24T18:00:00Z"),
			end: parseInstant("2026-10-25T06:00:00Z"),
			durationMinutes: 720,
		},
	});
	expect(result).toEqual([expect.objectContaining({ type: "max_daily" })]);
	expect(logViolation).toHaveBeenCalledTimes(1);
	expect(checkRestrictions).not.toHaveBeenCalled();
});
