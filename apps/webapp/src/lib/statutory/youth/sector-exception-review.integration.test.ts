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
import { loadStatutoryAcknowledgementHistory } from "../acknowledgement-history";
import { listStatutoryAcknowledgements, recordStatutoryAcknowledgement } from "../acknowledgements";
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
				evidence: { reason: "Hospitality", section14Permission: "abs_2_nr_1" },
			}),
		).rejects.toMatchObject({ _tag: "NotFoundError", entityType: "employee" });

		expect(await foreignExceptions()).toEqual([
			expect.objectContaining({ subjectKey: night.subjectKey, acknowledgementStatus: "none" }),
		]);
		expect(await listStatutoryAcknowledgements(db, { organizationId: org.id })).toEqual([]);
		expect(await listStatutoryAcknowledgements(db, { organizationId: other.id })).toEqual([]);
	});

	describe("the § 14 permission of a night-work exception (#2221)", () => {
		const exceptions = () =>
			listOpenYouthSectorExceptions(db, {
				organizationId: org.id,
				timezone: org.timezone,
				now: now(),
				includeAcknowledged: true,
			});

		const document = (
			finding: Awaited<ReturnType<typeof exceptions>>[number],
			evidence: Parameters<typeof acknowledgeYouthSectorException>[1]["evidence"],
		) =>
			acknowledgeYouthSectorException(db, {
				organizationId: org.id,
				actorUserId: owner.userId,
				now: now(),
				target: {
					employeeId: finding.employeeId,
					findingKind: finding.findingKind,
					subjectKey: finding.subjectKey,
					periodStart: finding.periodStart,
				},
				expectedFingerprint: finding.inputFingerprint,
				evidence,
			});

		it("records the permission the admin names, and the finding is documented", async () => {
			await lateShiftOf(org, owner);
			const [night] = await exceptions();

			const record = await document(night, {
				reason: "Our restaurant kitchen",
				section14Permission: "abs_2_nr_1",
			});

			expect(record.metadata).toEqual({ section14Permission: "abs_2_nr_1" });
			expect(await exceptions()).toEqual([
				expect.objectContaining({ subjectKey: night.subjectKey, acknowledgementStatus: "current" }),
			]);
		});

		it("refuses night work without a permission, recording nothing", async () => {
			await lateShiftOf(org, owner);
			const [night] = await exceptions();

			await expect(document(night, { reason: "Our restaurant kitchen" })).rejects.toMatchObject({
				_tag: "ValidationError",
				refusal: "jarbschg_section_14_permission",
				field: "section14Permission",
			});
			expect(await listStatutoryAcknowledgements(db, { organizationId: org.id })).toEqual([]);
		});

		it("refuses a permission for work that is no night work, recording nothing", async () => {
			const minor = await fx.employee(org, "minor-saturday", { birthday: "2011-01-01" });
			await seed.shift(org, minor, {
				subareaId: await seed.subarea(org, owner),
				creatorUserId: owner.userId,
				date: "2027-03-13",
				startTime: "09:00",
				endTime: "13:00",
			});
			const [saturday] = await exceptions();
			expect(saturday).toMatchObject({ findingKind: "jarbschg_saturday_work" });

			await expect(
				document(saturday, { reason: "Retail", section14Permission: "abs_2_nr_1" }),
			).rejects.toMatchObject({ refusal: "jarbschg_section_14_permission" });
			expect(await listStatutoryAcknowledgements(db, { organizationId: org.id })).toEqual([]);

			await document(saturday, { reason: "Retail: § 16 Abs. 2 JArbSchG" });
			expect(await exceptions()).toEqual([
				expect.objectContaining({
					findingKind: "jarbschg_saturday_work",
					acknowledgementStatus: "current",
				}),
			]);
		});

		it("keeps a night-work acknowledgement recorded before the permission was asked current", async () => {
			await lateShiftOf(org, owner);
			const [night] = await exceptions();
			await recordStatutoryAcknowledgement(db, {
				employeeId: night.employeeId,
				kind: "jarbschg_sector_exception",
				findingKind: night.findingKind,
				subjectKey: night.subjectKey,
				organizationId: org.id,
				actorUserId: owner.userId,
				inputFingerprint: night.inputFingerprint,
				reason: "Hospitality: § 14 Abs. 2 Nr. 1 JArbSchG",
			});

			expect(await exceptions()).toEqual([
				expect.objectContaining({ subjectKey: night.subjectKey, acknowledgementStatus: "current" }),
			]);
		});

		it("names in the acknowledgement history the permission each acknowledgement recorded", async () => {
			await lateShiftOf(org, owner);
			const [night] = await exceptions();
			await recordStatutoryAcknowledgement(db, {
				employeeId: night.employeeId,
				kind: "jarbschg_sector_exception",
				findingKind: night.findingKind,
				subjectKey: night.subjectKey,
				organizationId: org.id,
				actorUserId: owner.userId,
				inputFingerprint: night.inputFingerprint,
				reason: "Recorded before the permission was asked",
				// Before the command's row, which storage dates with the database clock.
				acknowledgedAt: new Date("2026-01-05T08:00:00Z"),
			});
			await document(night, { reason: "Bakery", section14Permission: "abs_2_nr_4" });

			const history = await loadStatutoryAcknowledgementHistory(db, {
				organizationId: org.id,
				subject: {
					employeeId: night.employeeId,
					kind: "jarbschg_sector_exception",
					findingKind: night.findingKind,
					subjectKey: night.subjectKey,
				},
				currentInputFingerprint: night.inputFingerprint,
				currentStatus: "current",
			});
			expect(history).toEqual([
				expect.objectContaining({ reason: "Bakery", section14Permission: "abs_2_nr_4" }),
				expect.objectContaining({
					reason: "Recorded before the permission was asked",
					section14Permission: null,
				}),
			]);
		});
	});
});
