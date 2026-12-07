/**
 * #2115: entering a work-ban period against publishing, approving and editing shifts (real
 * PostgreSQL, two connections). Whichever of the two reaches the employee's protection records
 * first finishes before the other looks: a record being entered refuses the publication, and a
 * publication being made leaves a finding for the record entered after it. The same holds for a
 * revoked willingness in a waivable period (#2116).
 *
 * A step is held mid-way with a table lock only it needs: a record being entered stops at its
 * audit row, a publication, edit or approval stops at the write of its shift, after its check.
 */
import { Effect, Layer } from "effect";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { DatabaseServiceLive } from "@/lib/effect/services/database.service";
import {
	ShiftRequestService,
	ShiftRequestServiceLive,
} from "@/lib/effect/services/shift-request.service";
import { ShiftService, ShiftServiceLive } from "@/lib/effect/services/shift.service";
import { shiftDateBounds } from "@/lib/scheduling/shift-date";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { STATUTORY_PUBLICATION_BLOCKED } from "../scheduling/publication-block";
import { youthSeed } from "../youth/testing/youth-seed";
import { statutoryBlockingScheduleContributors } from "../scheduling/contributors";
import { evaluateStatutoryFindings } from "../scheduling/evaluate";
import { recordMaternityAuthorization, voidMaternityAuthorization } from "./authorization-records";
import { recordEveningEnding } from "./evening-exception-endings";
import { acknowledgeEveningException } from "./evening-exception-review";
import { recordMaternityLimitsPeriod, recordMaternityWorkBan } from "./protection-records";
import { loadExceptionReviews } from "./testing/exception-reviews";
import { attestWillingness, recordOwnWillingness } from "./willingness-events";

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

const WINDOW = { start: "2027-03-01", endExclusive: "2027-03-08" };
const NOW = parseInstant("2027-02-01T09:00:00Z");

describe("entering a work-ban period while shifts go live (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2115race");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let employee: FixtureEmployee;
	let subareaId: string;

	const cleanup = async () => {
		// The fixture cleanup does not know shift requests.
		await admin.query(
			`delete from shift_request where shift_id in
			 (select id from shift where organization_id like 't2115race-org-%')`,
		);
		await fx.cleanup();
	};

	beforeEach(async () => {
		await cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
		employee = await fx.employee(org, "protected");
		await fx.membership(org, employee, "member");
		subareaId = await seed.subarea(org, owner);
	});
	afterAll(cleanup);

	const shift = (date: string, status: "draft" | "published") =>
		seed.shift(org, employee, {
			subareaId,
			creatorUserId: owner.userId,
			date,
			startTime: "08:00",
			endTime: "14:00",
			status,
		});

	const shiftRow = async (id: string) =>
		(
			await admin.query<{ status: string; employee_id: string | null; date: Date }>(
				"select status, employee_id, date from shift where id = $1",
				[id],
			)
		).rows[0];

	const ban = () =>
		recordMaternityWorkBan(db, {
			organizationId: org.id,
			employeeId: employee.employeeId,
			actorUserId: owner.userId,
			banKind: "mandatory",
			startsOn: "2027-03-04",
			endsOn: "2027-04-20",
		});

	const activeBans = async () =>
		(
			await admin.query("select id from employee_maternity_protection where employee_id = $1", [
				employee.employeeId,
			])
		).rowCount;

	const layer = Layer.mergeAll(ShiftServiceLive, ShiftRequestServiceLive).pipe(
		Layer.provide(DatabaseServiceLive),
	);
	type Outcome = { _tag: string; failure?: { message: string; refusal?: string } };
	const run = (effect: Effect.Effect<unknown, unknown, ShiftService | ShiftRequestService>) =>
		Effect.runPromise(effect.pipe(Effect.provide(layer), Effect.result)) as Promise<Outcome>;

	const publish = (window: { start: string; endExclusive: string } = WINDOW) =>
		run(
			Effect.gen(function* () {
				const service = yield* ShiftService;
				return yield* service.publishShifts(
					org.id,
					{
						start: shiftDateBounds(window.start, org.timezone).start,
						endExclusive: shiftDateBounds(window.endExclusive, org.timezone).start,
					},
					owner.userId,
					{ timezone: org.timezone, window, now: NOW },
				);
			}),
		);

	const moveIntoBan = (id: string) =>
		run(
			Effect.gen(function* () {
				const service = yield* ShiftService;
				return yield* service.upsertShift({
					id,
					organizationId: org.id,
					timezone: org.timezone,
					employeeId: employee.employeeId,
					subareaId,
					date: shiftDateBounds("2027-03-05", org.timezone).start,
					startTime: "08:00",
					endTime: "14:00",
					createdBy: owner.userId,
				});
			}),
		);

	/** An open published shift inside the period, which the employee asked to take. */
	async function pickupRequest() {
		const id = await shift("2027-03-05", "published");
		await admin.query("update shift set employee_id = null where id = $1", [id]);
		const requested = await run(
			Effect.gen(function* () {
				const service = yield* ShiftRequestService;
				return yield* service.requestPickup(org.id, {
					shiftId: id,
					requesterId: employee.employeeId,
				});
			}),
		);
		if (requested._tag !== "Success") throw new Error(JSON.stringify(requested));
		const { rows } = await admin.query<{ id: string }>(
			"select id from shift_request where shift_id = $1",
			[id],
		);
		return { shiftId: id, requestId: rows[0]?.id ?? "" };
	}

	const approve = (requestId: string) =>
		run(
			Effect.gen(function* () {
				const service = yield* ShiftRequestService;
				return yield* service.approveRequest(org.id, requestId, owner.employeeId);
			}),
		);

	/** Holds whoever next writes `table` until `release`. */
	async function holdWritesTo(table: "audit_log" | "shift") {
		const client = await admin.connect();
		await client.query("begin");
		await client.query(`lock table ${table} in share mode`);
		return async () => {
			await client.query("rollback");
			client.release();
		};
	}

	/** Resolves once `count` sessions wait for a lock of the kind. */
	async function waitingFor(
		what: "audit_log" | "shift" | "advisory",
		count = 1,
	): Promise<"waiting"> {
		const query =
			what === "advisory"
				? "select 1 from pg_locks where not granted and locktype = 'advisory'"
				: `select 1 from pg_locks where not granted and locktype = 'relation' and relation = '${what}'::regclass`;
		await vi.waitFor(
			async () => {
				if (((await admin.query(query)).rowCount ?? 0) < count) throw new Error("nobody waits");
			},
			{ timeout: 10_000, interval: 25 },
		);
		return "waiting";
	}

	const finished = <T>(step: Promise<T>) => step.then(() => "finished" as const);

	const stepsIntoThePeriod = [
		{
			name: "a publication",
			prepare: async () => {
				const id = await shift("2027-03-05", "draft");
				return {
					step: () => publish(),
					unchanged: { status: "draft" },
					id,
					live: { status: "published" },
				};
			},
		},
		{
			name: "an edit of a published shift",
			prepare: async () => {
				const id = await shift("2027-03-02", "published");
				return {
					step: () => moveIntoBan(id),
					id,
					unchanged: { date: shiftDateBounds("2027-03-02", org.timezone).start },
					live: { date: shiftDateBounds("2027-03-05", org.timezone).start },
				};
			},
		},
		{
			name: "an approved shift request",
			prepare: async () => {
				const { shiftId, requestId } = await pickupRequest();
				return {
					step: () => approve(requestId),
					id: shiftId,
					unchanged: { employee_id: null },
					live: { employee_id: employee.employeeId },
				};
			},
		},
	];

	describe.each(stepsIntoThePeriod)("$name", ({ prepare }) => {
		it("waits for a record being entered, and is refused once it is", async () => {
			const { step, id, unchanged } = await prepare();
			const release = await holdWritesTo("audit_log");
			let outcome: Promise<Outcome>;
			try {
				const recording = ban();
				await waitingFor("audit_log");
				outcome = step();
				expect(await Promise.race([finished(outcome), waitingFor("advisory")])).toBe("waiting");
				await release();
				await recording;
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({ _tag: "Failure" });
			expect(JSON.stringify(await outcome)).toMatch(/work restriction/);
			expect(await shiftRow(id)).toMatchObject(unchanged);
		});

		it("goes live before a record entered after its check is stored", async () => {
			const { step, id, live } = await prepare();
			const release = await holdWritesTo("shift");
			let outcome: Promise<Outcome>;
			let recording: Promise<unknown>;
			try {
				outcome = step();
				await waitingFor("shift");
				recording = ban();
				expect(await Promise.race([finished(recording), waitingFor("advisory")])).toBe("waiting");
				expect(await activeBans()).toBe(0);
				await release();
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({ _tag: "Success" });
			await recording;
			expect(await shiftRow(id)).toMatchObject(live);
			expect(await activeBans()).toBe(1);
		});
	});

	describe("what ends an evening exception (#2119)", () => {
		const eveningReviews = () =>
			loadExceptionReviews(db, { organizationId: org.id, now: NOW }, "maternity_evening_exception");
		const evening = async () => {
			clock.now = NOW.toString();
			const scope = {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
			};
			await recordMaternityLimitsPeriod(db, {
				...scope,
				startsOn: "2027-02-01",
				endsOn: "2027-06-30",
			});
			const id = await shift("2027-03-05", "draft");
			await admin.query("update shift set start_time = '16:00', end_time = '21:00' where id = $1", [
				id,
			]);
			const items = await eveningReviews();
			await acknowledgeEveningException(db, {
				organizationId: org.id,
				actorUserId: owner.userId,
				now: NOW,
				target: {
					employeeId: employee.employeeId,
					subjectKey: `shift:${id}`,
					periodStart: "2027-03-05",
				},
				expectedFingerprint: items[0].inputFingerprint,
				evidence: {
					willingness: true,
					medicalClearance: true,
					loneWorkRiskRuledOut: true,
					applicationReceivedOn: "2027-01-20",
				},
			});
			const end = () => recordEveningEnding(db, { ...scope, endingKind: "refusal" });
			return { id, end };
		};
		afterEach(() => {
			clock.now = null;
		});

		it("holds up a publication, which is then refused", async () => {
			const { id, end } = await evening();
			const release = await holdWritesTo("audit_log");
			let outcome: Promise<Outcome>;
			try {
				const recording = end();
				await waitingFor("audit_log");
				outcome = publish();
				expect(await Promise.race([finished(outcome), waitingFor("advisory")])).toBe("waiting");
				await release();
				await recording;
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({
				_tag: "Failure",
				failure: { refusal: STATUTORY_PUBLICATION_BLOCKED },
			});
			expect(await shiftRow(id)).toMatchObject({ status: "draft" });
		});

		it("waits for a publication, and finds its shift afterwards", async () => {
			const { id, end } = await evening();
			const release = await holdWritesTo("shift");
			let outcome: Promise<Outcome>;
			let recording: Promise<unknown>;
			try {
				outcome = publish();
				await waitingFor("shift");
				recording = end();
				expect(await Promise.race([finished(recording), waitingFor("advisory")])).toBe("waiting");
				await release();
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({ _tag: "Success" });
			await recording;
			expect(await shiftRow(id)).toMatchObject({ status: "published" });
			const items = await eveningReviews();
			expect(items).toMatchObject([{ subjectKey: `shift:${id}`, ended: true }]);
		});
	});

	describe("a voided authorization (#2121)", () => {
		const authorized = async () => {
			clock.now = NOW.toString();
			const scope = {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
			};
			await recordMaternityLimitsPeriod(db, {
				...scope,
				startsOn: "2027-02-01",
				endsOn: "2027-06-30",
			});
			const { id: authorizationId } = await recordMaternityAuthorization(db, {
				...scope,
				coversOvertime: false,
				coversNightWork: true,
				authority: "Bezirksregierung",
				decidedOn: "2027-01-20",
				validFrom: "2027-03-01",
				validUntil: "2027-03-31",
			});
			const id = await shift("2027-03-05", "draft");
			await admin.query("update shift set start_time = '22:00', end_time = '23:00' where id = $1", [
				id,
			]);
			return { id, revoke: () => voidMaternityAuthorization(db, { ...scope, authorizationId }) };
		};
		afterEach(() => {
			clock.now = null;
		});

		it("holds up a publication, which is then refused", async () => {
			const { id, revoke } = await authorized();
			const release = await holdWritesTo("audit_log");
			let outcome: Promise<Outcome>;
			try {
				const recording = revoke();
				await waitingFor("audit_log");
				outcome = publish();
				expect(await Promise.race([finished(outcome), waitingFor("advisory")])).toBe("waiting");
				await release();
				await recording;
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({
				_tag: "Failure",
				failure: { refusal: STATUTORY_PUBLICATION_BLOCKED },
			});
			expect(await shiftRow(id)).toMatchObject({ status: "draft" });
		});

		it("waits for a publication, whose shift stays published", async () => {
			const { id, revoke } = await authorized();
			const release = await holdWritesTo("shift");
			let outcome: Promise<Outcome>;
			let recording: Promise<unknown>;
			try {
				outcome = publish();
				await waitingFor("shift");
				recording = revoke();
				expect(await Promise.race([finished(recording), waitingFor("advisory")])).toBe("waiting");
				await release();
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({ _tag: "Success" });
			await recording;
			expect(await shiftRow(id)).toMatchObject({ status: "published" });
		});
	});

	it("does not hold up a record while an approval waits for its shift", async () => {
		const { shiftId, requestId } = await pickupRequest();
		// Another planner is saving the shift: it holds the row and asks for the employee's records next.
		const planner = await admin.connect();
		try {
			await planner.query("begin");
			await planner.query("select 1 from shift where id = $1 for update", [shiftId]);
			const approval = approve(requestId);
			await vi.waitFor(async () => {
				const { rowCount } = await admin.query(
					"select 1 from pg_locks where not granted and locktype in ('transactionid', 'tuple')",
				);
				if (!rowCount) throw new Error("the approval does not wait yet");
			});
			await ban();
			await planner.query("commit");
			expect(await approval).toMatchObject({
				_tag: "Failure",
				failure: { refusal: STATUTORY_PUBLICATION_BLOCKED },
			});
		} finally {
			await planner.query("rollback");
			planner.release();
		}
	});

	it("judges an approval on the day another planner just moved the shift to", async () => {
		const { shiftId, requestId } = await pickupRequest();
		await admin.query("update shift set date = $2 where id = $1", [
			shiftId,
			shiftDateBounds("2027-03-02", org.timezone).start,
		]);
		await ban();
		const planner = await admin.connect();
		try {
			await planner.query("begin");
			await planner.query("update shift set date = $2 where id = $1", [
				shiftId,
				shiftDateBounds("2027-03-05", org.timezone).start,
			]);
			const approval = approve(requestId);
			await vi.waitFor(async () => {
				const { rowCount } = await admin.query(
					"select 1 from pg_locks where not granted and locktype in ('transactionid', 'tuple')",
				);
				if (!rowCount) throw new Error("the approval does not wait yet");
			});
			await planner.query("commit");
			expect(await approval).toMatchObject({
				_tag: "Failure",
				failure: { refusal: STATUTORY_PUBLICATION_BLOCKED },
			});
			expect((await shiftRow(shiftId))?.employee_id).toBeNull();
		} finally {
			await planner.query("rollback");
			planner.release();
		}
	});

	describe("shifts going live at the same time in a limits period (#2117)", () => {
		const limits = () =>
			recordMaternityLimitsPeriod(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				startsOn: "2027-02-01",
				endsOn: "2027-04-20",
			});
		/** Both published, each within the limits; moved to the same day they are 12 hours of it. */
		const moveTo = (id: string, startTime: string, endTime: string) =>
			run(
				Effect.gen(function* () {
					const service = yield* ShiftService;
					return yield* service.upsertShift({
						id,
						organizationId: org.id,
						timezone: org.timezone,
						employeeId: employee.employeeId,
						subareaId,
						date: shiftDateBounds("2027-03-05", org.timezone).start,
						startTime,
						endTime,
						createdBy: owner.userId,
					});
				}),
			);

		it("judges one after the other, so together they break no limit", async () => {
			await limits();
			const first = await shift("2027-03-02", "published");
			const second = await shift("2027-03-03", "published");
			const release = await holdWritesTo("shift");
			let edits: Promise<Outcome>[] = [];
			try {
				edits = [moveTo(first, "08:00", "14:00")];
				await waitingFor("shift");
				edits.push(moveTo(second, "14:00", "20:00"));
				expect(await Promise.race([finished(edits[1]), waitingFor("advisory")])).toBe("waiting");
				await release();
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await edits[0]).toMatchObject({ _tag: "Success" });
			expect(await edits[1]).toMatchObject({
				_tag: "Failure",
				failure: { refusal: STATUTORY_PUBLICATION_BLOCKED },
			});
		});

		it("judges two publications one after the other, though each ignores the other's drafts", async () => {
			await limits();
			const sunday = await shift("2027-03-07", "draft");
			const monday = await shift("2027-03-08", "draft");
			// Ten hours of rest between them.
			await admin.query("update shift set start_time = '14:00', end_time = '22:00' where id = $1", [
				sunday,
			]);
			const release = await holdWritesTo("shift");
			let publications: Promise<Outcome>[] = [];
			try {
				publications = [publish({ start: "2027-03-08", endExclusive: "2027-03-09" })];
				await waitingFor("shift");
				publications.push(publish({ start: "2027-03-07", endExclusive: "2027-03-08" }));
				expect(await Promise.race([finished(publications[1]), waitingFor("advisory")])).toBe(
					"waiting",
				);
				await release();
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await publications[0]).toMatchObject({ _tag: "Success" });
			expect(await publications[1]).toMatchObject({ _tag: "Failure" });
			expect(await shiftRow(monday)).toMatchObject({ status: "published" });
			expect(await shiftRow(sunday)).toMatchObject({ status: "draft" });
		});

		it("waits for a limits period being entered, and is refused once it is", async () => {
			const id = await shift("2027-03-05", "draft");
			await admin.query("update shift set end_time = '17:01' where id = $1", [id]);
			const release = await holdWritesTo("audit_log");
			let outcome: Promise<Outcome>;
			try {
				const recording = limits();
				await waitingFor("audit_log");
				outcome = publish();
				expect(await Promise.race([finished(outcome), waitingFor("advisory")])).toBe("waiting");
				await release();
				await recording;
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({
				_tag: "Failure",
				failure: { refusal: STATUTORY_PUBLICATION_BLOCKED },
			});
			expect(await shiftRow(id)).toMatchObject({ status: "draft" });
		});
	});

	describe("revoking willingness in a waivable period (#2116)", () => {
		// The clock events take effect by: before the period, whenever this suite runs.
		beforeEach(() => {
			clock.now = "2027-02-01T09:00:00Z";
		});
		afterEach(() => {
			clock.now = null;
		});

		const waivable = async () =>
			(
				await recordMaternityWorkBan(db, {
					organizationId: org.id,
					employeeId: employee.employeeId,
					actorUserId: owner.userId,
					banKind: "waivable",
					startsOn: "2027-03-04",
					endsOn: "2027-04-20",
				})
			).id;
		const write = (recordId: string, eventKind: "declaration" | "revocation") =>
			recordOwnWillingness(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: employee.userId,
				recordId,
				eventKind,
			});
		const attestRevocation = (recordId: string) =>
			attestWillingness(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				recordId,
				eventKind: "revocation",
				effectiveAt: { date: "2027-03-05", time: "10:00" },
			});
		const willing = async () => {
			const recordId = await waivable();
			await write(recordId, "declaration");
			return recordId;
		};
		const eventCount = async () =>
			(
				await admin.query(
					"select id from employee_maternity_willingness_event where employee_id = $1",
					[employee.employeeId],
				)
			).rowCount;
		const findings = () =>
			evaluateStatutoryFindings(
				db,
				{
					organizationId: org.id,
					timezone: org.timezone,
					window: WINDOW,
					employeeIds: [employee.employeeId],
					now: NOW,
				},
				statutoryBlockingScheduleContributors,
			);

		describe.each(stepsIntoThePeriod)("$name", ({ prepare }) => {
			it("goes live while she is willing", async () => {
				await willing();
				const { step, id, live } = await prepare();
				expect(await step()).toMatchObject({ _tag: "Success" });
				expect(await shiftRow(id)).toMatchObject(live);
				expect(await findings()).toEqual([]);
			});

			it("waits for a revocation being recorded, and is refused once it is", async () => {
				const recordId = await willing();
				const { step, id, unchanged } = await prepare();
				const release = await holdWritesTo("audit_log");
				let outcome: Promise<Outcome>;
				try {
					const revoking = write(recordId, "revocation");
					await waitingFor("audit_log");
					outcome = step();
					expect(await Promise.race([finished(outcome), waitingFor("advisory")])).toBe("waiting");
					await release();
					await revoking;
				} catch (error) {
					await release().catch(() => undefined);
					throw error;
				}
				expect(await outcome).toMatchObject({ _tag: "Failure" });
				expect(JSON.stringify(await outcome)).toMatch(/work restriction/);
				expect(await shiftRow(id)).toMatchObject(unchanged);
			});

			it("goes live before a revocation made after its check, which then finds the shift", async () => {
				const recordId = await willing();
				const { step, id, live } = await prepare();
				const release = await holdWritesTo("shift");
				let outcome: Promise<Outcome>;
				let revoking: Promise<unknown>;
				try {
					outcome = step();
					await waitingFor("shift");
					revoking = write(recordId, "revocation");
					expect(await Promise.race([finished(revoking), waitingFor("advisory")])).toBe("waiting");
					expect(await eventCount()).toBe(1);
					await release();
				} catch (error) {
					await release().catch(() => undefined);
					throw error;
				}
				expect(await outcome).toMatchObject({ _tag: "Success" });
				await revoking;
				expect(await eventCount()).toBe(2);
				// Published still, and a finding now.
				expect(await shiftRow(id)).toMatchObject({ ...live, status: "published" });
				expect(await findings()).toEqual([
					expect.objectContaining({
						kind: "muschg_work_ban",
						subjectKey: `shift:${id}`,
						severity: "critical",
						blocksPublication: true,
					}),
				]);
			});
		});

		it("holds a publication for an attested revocation too, and judges its effective time", async () => {
			const recordId = await willing();
			// 08:00–14:00 on the day she stops being willing at 10:00.
			const id = await shift("2027-03-05", "draft");
			const release = await holdWritesTo("audit_log");
			let outcome: Promise<Outcome>;
			try {
				const revoking = attestRevocation(recordId);
				await waitingFor("audit_log");
				outcome = publish();
				expect(await Promise.race([finished(outcome), waitingFor("advisory")])).toBe("waiting");
				await release();
				await revoking;
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({ _tag: "Failure" });
			expect(await shiftRow(id)).toMatchObject({ status: "draft" });
			expect(await findings()).toEqual([expect.objectContaining({ coveredMinutes: 240 })]);
		});

		it("holds a publication for a declaration being recorded, and lets it through once it is", async () => {
			const recordId = await waivable();
			const id = await shift("2027-03-05", "draft");
			const release = await holdWritesTo("audit_log");
			let outcome: Promise<Outcome>;
			try {
				const declaring = write(recordId, "declaration");
				await waitingFor("audit_log");
				outcome = publish();
				expect(await Promise.race([finished(outcome), waitingFor("advisory")])).toBe("waiting");
				await release();
				await declaring;
			} catch (error) {
				await release().catch(() => undefined);
				throw error;
			}
			expect(await outcome).toMatchObject({ _tag: "Success" });
			expect(await shiftRow(id)).toMatchObject({ status: "published" });
		});
	});
});
