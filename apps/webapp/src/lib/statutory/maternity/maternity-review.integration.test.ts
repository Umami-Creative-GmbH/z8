/**
 * #2115: the Maternity protection review domain (real PostgreSQL). Org admins read the detail a
 * shift in a work-ban period breaks (rule, legal reference, recorded work too) in Reviews &
 * Conflicts and the Compliance Command Center counts; it cannot be acknowledged.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import { loadStatutoryMonitorFindings, loadStatutoryReviewInbox } from "../review-inbox";
import { youthSeed } from "../youth/testing/youth-seed";
import { maternityScheduleContributor } from "./maternity-contributor";
import { recordMaternityWorkBan } from "./protection-records";
import { recordOwnWillingness } from "./willingness-events";

const clock = vi.hoisted(() => ({ now: null as string | null }));

/** The instant willingness events take effect by; null: the real time. */
vi.mock("@/lib/datetime/temporal-core", async (importOriginal) => {
	const original = await importOriginal<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...original,
		systemClock: Object.freeze({
			nowInstant: () =>
				clock.now ? original.parseInstant(clock.now) : original.systemClock.nowInstant(),
		}),
	};
});

const NOW = parseInstant("2027-03-01T09:00:00Z");

describe("the Maternity protection review domain (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2115rv");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
	});
	afterEach(() => {
		clock.now = null;
	});
	afterAll(fx.cleanup);

	it("lists a shift and recorded work in a work-ban period with their MuSchG detail", async () => {
		const employee = await fx.employee(org, "protected");
		await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "mandatory",
			startsOn: "2027-02-20",
			endsOn: "2027-04-20",
		});
		const subareaId = await seed.subarea(org, owner);
		const shift = await seed.shift(org, employee, {
			subareaId,
			creatorUserId: owner.userId,
			date: "2027-03-03",
			startTime: "08:00",
			endTime: "12:00",
			status: "published",
		});
		const work = await seed.work(org, employee, "2027-02-26", "09:00", 60);

		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now: NOW,
			read: {},
		});
		expect(inbox.domains).toContainEqual(
			expect.objectContaining({
				domain: "maternity_protection",
				status: "loaded",
				critical: 2,
				pendingAcknowledgements: 0,
			}),
		);
		const items = inbox.items.filter((item) => item.reviewDomain === "maternity_protection");
		expect(items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					domain: "maternity_protection",
					kind: "muschg_work_ban",
					subjectKey: `shift:${shift}`,
					legalReference: "§ 3 Abs. 2, § 16 MuSchG",
					acknowledgeable: false,
					acknowledgementKind: null,
					employeeName: expect.stringContaining("protected"),
				}),
				expect.objectContaining({ kind: "muschg_work_ban", subjectKey: `work:${work.id}` }),
			]),
		);
		expect(items).toHaveLength(2);

		const monitor = await loadStatutoryMonitorFindings(db, {
			organizationId: org.id,
			timezone: org.timezone,
			now: NOW,
		});
		expect(monitor.filter((item) => item.reviewDomain === "maternity_protection")).toHaveLength(2);
	});

	it("finds recorded work that ends inside a period, however long before it started", async () => {
		const employee = await fx.employee(org, "long");
		await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "mandatory",
			startsOn: "2027-02-25",
			endsOn: "2027-04-20",
		});
		// 22 Feb 09:00 to 25 Feb 10:00, three days before the judged day.
		const work = await seed.work(org, employee, "2027-02-22", "09:00", 73 * 60);
		const preferences = await loadOrganizationStatutoryPreferences(db, org.id);
		const judge = (start: string, endExclusive: string) =>
			maternityScheduleContributor.evaluate({
				db,
				organizationId: org.id,
				timezone: org.timezone,
				window: { start, endExclusive },
				employeeIds: [employee.employeeId],
				proposedShifts: [],
				replacesShiftId: null,
				preferences,
				now: NOW,
			});
		const expected = [
			expect.objectContaining({
				subjectKey: `work:${work.id}`,
				blocksPublication: false,
				summary: expect.objectContaining({ used: { unit: "minutes", value: 600 } }),
			}),
		];
		expect(await judge("2027-02-25", "2027-02-26")).toEqual(expected);
		// Any judged day the work touches reports the same minutes, also far from the period.
		expect(await judge("2027-02-22", "2027-02-23")).toEqual(expected);
		expect(await judge("2027-02-26", "2027-02-27")).toEqual([]);
	});

	it("lists a published future shift once willingness is revoked, work before it never (#2116)", async () => {
		const employee = await fx.employee(org, "willing");
		const subareaId = await seed.subarea(org, owner);
		const published = await seed.shift(org, employee, {
			subareaId,
			creatorUserId: owner.userId,
			date: "2027-03-03",
			startTime: "08:00",
			endTime: "12:00",
			status: "published",
		});
		const record = await recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "waivable",
			startsOn: "2027-02-20",
			endsOn: "2027-04-02",
		});
		const items = async () =>
			(await loadStatutoryReviewInbox(db, { organizationId: org.id, now: NOW, read: {} })).items
				.filter((item) => item.reviewDomain === "maternity_protection")
				.map((item) => [item.subjectKey, item.legalReference, item.acknowledgeable]);
		const write = (at: string, eventKind: "declaration" | "revocation") => {
			clock.now = at;
			return recordOwnWillingness(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: employee.userId,
				recordId: record.id,
				eventKind,
			});
		};
		const finding = [`shift:${published}`, "§ 3 Abs. 1, 5 MuSchG", false];
		expect(await items()).toEqual([finding]);

		await write("2027-02-24T09:00:00Z", "declaration");
		// Worked while willing, the day before she revokes.
		await seed.work(org, employee, "2027-02-27", "09:00", 60);
		expect(await items()).toEqual([]);

		await write("2027-02-28T09:00:00Z", "revocation");
		expect(await items()).toEqual([finding]);
		const { rows } = await admin.query("select status from shift where id = $1", [published]);
		expect(rows).toEqual([{ status: "published" }]);

		// Work after the revocation is found beside it, the earlier work still is not.
		const after = await seed.work(org, employee, "2027-02-28", "11:00", 60);
		expect((await items()).map(([subject]) => subject).sort()).toEqual(
			[`shift:${published}`, `work:${after.id}`].sort(),
		);
	});
});
