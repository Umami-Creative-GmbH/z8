import { expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import type { ComplianceWarning } from "@/lib/effect/services/work-policy.service";
import { afterCommitFollowUps, type ClockOutFollowUpEffects } from "./follow-ups";

vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn() }) }));

const warning = (type: ComplianceWarning["type"]): ComplianceWarning => ({
	type,
	message: type,
	actualValue: 1,
	limitValue: 0,
	severity: "violation",
});

const closure = {
	organizationId: "org",
	employeeId: "employee",
	actorUserId: "user",
	workPeriodId: "period",
	start: parseInstant("2027-03-04T07:00:00Z"),
	end: parseInstant("2027-03-04T16:00:00Z"),
	durationMinutes: 540,
	projectId: null,
	surchargeSnapshot: null,
	balanceRefreshCommitted: true,
	timezone: "Europe/Berlin",
};

/** The effects of a clock-out whose break enforcement divides the work, and the steps they took. */
function dividingEffects(overrides: Partial<ClockOutFollowUpEffects> = {}) {
	const steps: string[] = [];
	const effects: ClockOutFollowUpEffects = {
		checkCompliance: async () => {
			steps.push("policy");
			return [warning("max_daily")];
		},
		enforceBreaks: async () => {
			steps.push("breaks");
			return { wasAdjusted: true, affectedWorkPeriodIds: ["period", "generated"] };
		},
		checkWorkRestrictions: async ({ workPeriodIds }) => {
			steps.push(`restrictions of ${workPeriodIds.join("+")}`);
			return [warning("work_restriction")];
		},
		reconcileSurcharges: async () => {},
		markBalanceDirty: async () => {},
		checkProjectBudget: async () => {},
		...overrides,
	};
	return { effects, steps };
}

it("judges work restrictions on what break enforcement left, the policy before it (#2117)", async () => {
	const { effects, steps } = dividingEffects();
	const advice = await afterCommitFollowUps(effects).afterClockOut(closure);
	expect(steps).toEqual(["policy", "breaks", "restrictions of period+generated"]);
	expect(advice.complianceWarnings?.map(({ type }) => type)).toEqual([
		"max_daily",
		"work_restriction",
	]);
});

it("judges the closed period when break enforcement fails, and keeps the policy's warnings (#2117)", async () => {
	const { effects, steps } = dividingEffects({
		enforceBreaks: async () => {
			throw new Error("unavailable");
		},
	});
	const advice = await afterCommitFollowUps(effects).afterClockOut(closure);
	expect(steps).toEqual(["policy", "restrictions of period"]);
	expect(advice.complianceWarnings).toHaveLength(2);

	const failing = dividingEffects({
		checkWorkRestrictions: async () => {
			throw new Error("unavailable");
		},
	});
	expect(
		(await afterCommitFollowUps(failing.effects).afterClockOut(closure)).complianceWarnings,
	).toEqual([warning("max_daily")]);
});
