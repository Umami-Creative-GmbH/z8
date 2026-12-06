/**
 * #2212: documenting a youth sector exception through the documenting command (real PostgreSQL).
 * Organization-scoped: another organization's finding is refused as not found before anything is
 * judged. The shared rules (refusals, order, recording) are proven by
 * `documenting/documenting-command.integration.test.ts`; the publish-block lift by the settings
 * action suite.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { listStatutoryAcknowledgements } from "../acknowledgements";
import {
	acknowledgeYouthSectorException,
	listOpenYouthSectorExceptions,
} from "./sector-exception-review";
import { localInstant, youthSeed } from "./testing/youth-seed";

describe("youth sector exceptions (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2212se");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
	});
	afterAll(fx.cleanup);

	// A Tuesday inside the review window (2027-02-23 to 2027-04-28).
	const now = () => localInstant("2027-03-02", "12:00", org.timezone);
	const tuesday = "2027-03-09";

	/** A 16-year-old in `organization` with work until 21:00: a night-work sector exception. */
	async function lateShiftOf(organization: FixtureOrganization, creator: FixtureEmployee) {
		const minor = await fx.employee(organization, `minor-${organization.id}`, {
			birthday: "2011-01-01",
		});
		await seed.shift(organization, minor, {
			subareaId: await seed.subarea(organization, creator),
			creatorUserId: creator.userId,
			date: tuesday,
			startTime: "17:00",
			endTime: "21:00",
		});
		return minor;
	}

	it("refuses another organization's finding as not found, recording nothing", async () => {
		const other = await fx.organization("b");
		const otherOwner = await fx.employee(other, "other-owner", { role: "admin" });
		const foreign = await lateShiftOf(other, otherOwner);
		const foreignExceptions = () =>
			listOpenYouthSectorExceptions(db, {
				organizationId: other.id,
				timezone: other.timezone,
				now: now(),
				includeAcknowledged: true,
			});
		const [night] = await foreignExceptions();
		expect(night).toMatchObject({
			employeeId: foreign.employeeId,
			findingKind: "jarbschg_night_work",
		});

		await expect(
			acknowledgeYouthSectorException(db, {
				organizationId: org.id,
				actorUserId: owner.userId,
				now: now(),
				target: {
					employeeId: night.employeeId,
					findingKind: night.findingKind,
					subjectKey: night.subjectKey,
					periodStart: night.periodStart,
				},
				expectedFingerprint: night.inputFingerprint,
				evidence: { reason: "Hospitality" },
			}),
		).rejects.toMatchObject({ _tag: "NotFoundError", entityType: "employee" });

		expect(await foreignExceptions()).toEqual([
			expect.objectContaining({ subjectKey: night.subjectKey, acknowledgementStatus: "none" }),
		]);
		expect(await listStatutoryAcknowledgements(db, { organizationId: org.id })).toEqual([]);
		expect(await listStatutoryAcknowledgements(db, { organizationId: other.id })).toEqual([]);
	});
});
