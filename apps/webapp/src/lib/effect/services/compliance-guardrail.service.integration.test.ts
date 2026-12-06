/**
 * #2241 (spec #2233 story 19): the compliance status counts an employee's compliance exceptions
 * still awaiting a decision, by the same predicate the Approval inbox and My Requests agree on.
 * One left undecided until its valid-until is expired there, so it is not pending here either.
 */
import { Effect, Layer } from "effect";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import {
	ComplianceGuardrailService,
	ComplianceGuardrailServiceLive,
} from "@/lib/effect/services/compliance-guardrail.service";
import { DatabaseServiceLive } from "@/lib/effect/services/database.service";
import { WorkPolicyServiceLive } from "@/lib/effect/services/work-policy.service";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";

const layer = ComplianceGuardrailServiceLive.pipe(
	Layer.provide(WorkPolicyServiceLive),
	Layer.provide(DatabaseServiceLive),
);

const NOW = parseInstant("2026-11-20T12:00:00Z");

describe("compliance status: pending exceptions (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2241cs");
	let org: FixtureOrganization;
	let worker: FixtureEmployee;

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		worker = await fx.employee(org, "worker");
	});
	afterAll(fx.cleanup);

	async function exception(status: "pending" | "approved" | "expired", validUntil: string) {
		await admin.query(
			`insert into compliance_exception (organization_id, employee_id, exception_type, status, reason,
			   valid_from, valid_until, created_by, updated_at)
			 values ($1, $2, 'overtime_daily', $3, 'Release night', $4::timestamptz - interval '24 hours',
			   $4::timestamptz, $5, now())`,
			[org.id, worker.employeeId, status, validUntil, worker.userId],
		);
	}

	function pendingExceptions() {
		return Effect.runPromise(
			Effect.gen(function* () {
				const service = yield* ComplianceGuardrailService;
				const status = yield* service.getComplianceStatus({
					employeeId: worker.employeeId,
					currentSessionMinutes: 0,
					timezone: org.timezone,
					now: NOW,
				});
				return status.pendingExceptions;
			}).pipe(Effect.provide(layer)),
		);
	}

	it("counts a pending exception until its valid-until, and not from then on", async () => {
		// Valid until half a millisecond after now: still awaiting a decision.
		await exception("pending", "2026-11-20T12:00:00.000500Z");
		await exception("pending", "2026-11-21T06:00:00Z");
		// Exactly at valid-until, and before it: expired, as My Requests shows them.
		await exception("pending", "2026-11-20T12:00:00Z");
		await exception("pending", "2026-11-20T11:59:59.999500Z");
		// Neither decided nor stored as expired ones are pending.
		await exception("approved", "2026-11-21T06:00:00Z");
		await exception("expired", "2026-11-19T06:00:00Z");

		expect(await pendingExceptions()).toBe(2);
	});
});
