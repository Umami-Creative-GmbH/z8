/**
 * #2115: a failed query on protection records (real PostgreSQL) names none of the values it bound.
 * drizzle-orm's error repeats them in its message, `params` and cause, and PostgreSQL's may echo the
 * row; neither may reach the console, the logger or a trace span, nor the caller's error.
 */
import { inspect } from "node:util";
import { trace } from "@opentelemetry/api";
import { and, type SQL, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { employee as employeeTable } from "@/db/schema";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import { type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import type { StubCaller } from "@/test/organization-action";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import { youthSeed } from "../youth/testing/youth-seed";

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

const harness = vi.hoisted(() => ({ caller: null as StubCaller | null, output: [] as unknown[] }));

vi.mock("@/lib/effect/runtime", async () => {
	const { Layer } = await import("effect");
	const { db } = await import("@/db");
	const { makeDatabaseService } = await import("@/lib/effect/services/database.service");
	const { ShiftServiceLive } = await import("@/lib/effect/services/shift.service");
	const { CoverageServiceLive } = await import("@/lib/effect/services/coverage.service");
	const { WorkPolicyServiceLive } = await import("@/lib/effect/services/work-policy.service");
	const { organizationActionStubLayer } = await import("@/test/organization-action");
	const boundary = organizationActionStubLayer(() => harness.caller, makeDatabaseService(db));
	return (await import("@/test/effect-runtime")).runtimeModuleOver(
		Layer.mergeAll(ShiftServiceLive, CoverageServiceLive, WorkPolicyServiceLive).pipe(
			Layer.provideMerge(boundary),
		),
	);
});
vi.mock("@/lib/logger", () => {
	const write = (...args: unknown[]) => harness.output.push(...args);
	const logger = { error: write, warn: write, info: write, debug: write, child: () => logger };
	return { logger, createLogger: () => logger };
});

const {
	attestWillingnessAction,
	listEveningEndingsAction,
	listMaternityAuthorizationsAction,
	listMaternityProtectionRecordsAction,
	listOwnMaternityProtectionRecordsAction,
	recordEveningEndingAction,
	recordMaternityAuthorizationAction,
	recordMaternityLimitsPeriodAction,
	recordMaternityWorkBanAction,
	recordOwnWillingnessAction,
	voidMaternityProtectionRecordAction,
} = await import("@/app/[locale]/(app)/settings/employees/maternity-protection-actions");
const { acknowledgeEveningExceptionAction } =
	await import("@/app/[locale]/(app)/settings/contracts/maternity-evening-exception-actions");
const { acknowledgeSundayHolidayExceptionAction } =
	await import("@/app/[locale]/(app)/settings/contracts/maternity-sunday-holiday-exception-actions");
const { getScheduleComplianceSummary, publishShifts, upsertShift } =
	await import("@/app/[locale]/(app)/scheduling/actions/shift-actions");
const { checkWorkRestrictionsAfterClockOut } =
	await import("@/lib/time-tracking/clock-out-effects");
const { runtime } = await import("@/lib/effect/runtime");
const { maternityScheduleContributor } = await import("./maternity-contributor");
const { holdProtectionRecords } = await import("./protection-lock");
const {
	listMaternityProtectionRecords,
	loadActiveProtection,
	readMaternityProtectionRecordsForExport,
	recordMaternityLimitsPeriod,
	recordMaternityWorkBan,
	voidMaternityProtectionRecord,
} = await import("./protection-records");
const {
	attestWillingness,
	loadWillingnessEvents,
	readWillingnessEventsForExport,
	recordOwnWillingness,
} = await import("./willingness-events");
const {
	listMaternityAuthorizations,
	loadActiveAuthorizations,
	readMaternityAuthorizationsForExport,
	recordMaternityAuthorization,
	voidMaternityAuthorization,
} = await import("./authorization-records");
const {
	listEveningEndings,
	readEveningEndingsForExport,
	recordEveningEnding,
	withdrawEveningEnding,
} = await import("./evening-exception-endings");
const { acknowledgeEveningException, readEveningExceptionsForExport } =
	await import("./evening-exception-review");
const { acknowledgeSundayHolidayException, readSundayHolidayExceptionsForExport } =
	await import("./sunday-holiday-exception-review");
const { maternityProtectionReviewList } = await import("./review-list");
const { statutoryReviewListContext } = await import("../review-inbox");
const { loadExceptionReviews } = await import("./testing/exception-reviews");
const { withoutBoundValues } = await import("./value-free-failure");

const WEEK = { startDate: "2027-03-01", endDateExclusive: "2027-03-08" };
const STARTS_ON = "2027-03-03";
const ENDS_ON = "2027-04-20";

/** What a value printed anywhere in `values` looks like: errors with message, stack and causes. */
const printed = (values: readonly unknown[]) =>
	values
		.map((value) => inspect(value, { depth: null, showHidden: true, maxStringLength: null }))
		.join("\n");

describe("failed queries on maternity protection records (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2115lk");
	const seed = youthSeed(admin);
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let employee: FixtureEmployee;
	let subareaId: string;
	let recordId: string;

	const asOwner = () => {
		harness.caller = {
			userId: owner.userId,
			activeOrganizationId: org.id,
			membershipRole: "owner",
			employee: null,
		};
	};
	const period = () => ({
		employeeId: employee.employeeId,
		banKind: "mandatory" as const,
		startsOn: "2027-05-01",
		endsOn: "2027-05-31",
	});

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		await fx.membership(org, owner, "owner");
		employee = await fx.employee(org, "protected");
		await fx.membership(org, employee, "member");
		subareaId = await seed.subarea(org, owner);
		asOwner();
		const record = await recordMaternityWorkBan(db, {
			...period(),
			organizationId: org.id,
			actorUserId: owner.userId,
			startsOn: STARTS_ON,
			endsOn: ENDS_ON,
		});
		recordId = record.id;

		harness.output.length = 0;
		const write = (...args: unknown[]) => void harness.output.push(...args);
		for (const method of ["error", "warn", "log", "info", "debug"] as const) {
			vi.spyOn(console, method).mockImplementation(write);
		}
		const span = {
			recordException: write,
			setStatus: write,
			setAttribute: write,
			setAttributes: write,
			addEvent: write,
			end: () => {},
			spanContext: () => ({ traceId: "", spanId: "", traceFlags: 0 }),
			isRecording: () => true,
		};
		vi.spyOn(trace, "getTracer").mockReturnValue({
			startSpan: () => span,
			startActiveSpan: (...args: unknown[]) => {
				write(...args.slice(0, -1));
				return (args.at(-1) as (active: unknown) => unknown)(span);
			},
		} as never);
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});
	afterAll(async () => {
		try {
			await fx.cleanup();
		} finally {
			await runtime.dispose();
		}
	});

	/** PostgreSQL refuses the write, repeating the whole row as a constraint violation may. */
	async function whileWritesFail<T>(
		run: () => Promise<T>,
		table = "employee_maternity_protection",
	): Promise<T> {
		await admin.query(`
			create function t2115lk_refuse() returns trigger language plpgsql as $$
			begin raise exception 'refused %', new using detail = new::text, errcode = '23514'; end $$;
			create trigger t2115lk_refuse before insert or update on ${table}
			for each row execute function t2115lk_refuse();
		`);
		try {
			return await run();
		} finally {
			await admin.query(`drop trigger t2115lk_refuse on ${table}; drop function t2115lk_refuse()`);
		}
	}

	async function whileTableMissing<T>(table: string, run: () => Promise<T>): Promise<T> {
		await admin.query(`alter table ${table} rename to t2115lk_away`);
		try {
			return await run();
		} finally {
			await admin.query(`alter table t2115lk_away rename to ${table}`);
		}
	}

	/**
	 * `database`, but inside its transactions a read from the employee table fails: PostgreSQL
	 * refuses its condition, which calls a function it does not know, and the error repeats what the
	 * read bound. The protection lock takes the employee's row through `execute`, so it still succeeds.
	 */
	function whileEmployeeUnreadable(database: typeof db): typeof db {
		type Query = { where(condition: SQL | undefined): unknown };
		const unreadable = (tx: object) =>
			new Proxy(tx, {
				get(target, property) {
					const value = Reflect.get(target, property);
					if (typeof value !== "function") return value;
					if (property !== "select") return value.bind(target);
					return (...fields: unknown[]) => {
						const builder = value.apply(target, fields) as { from(table: unknown): Query };
						return {
							from(table: unknown) {
								const query = builder.from(table);
								if (table !== employeeTable) return query;
								const where = query.where.bind(query);
								query.where = (condition) =>
									where(and(condition, sql`t2217_unreadable_employee()`));
								return query;
							},
						};
					};
				},
			});
		return new Proxy(database, {
			get(target, property, receiver) {
				if (property !== "transaction") return Reflect.get(target, property, receiver);
				return (run: (tx: object) => Promise<unknown>, config?: unknown) =>
					target.transaction((tx) => run(unreadable(tx)), config as never);
			},
		});
	}

	function expectNoBoundValues(values: readonly unknown[]) {
		const text = printed(values);
		for (const bound of [
			employee.employeeId,
			owner.userId,
			org.id,
			recordId,
			STARTS_ON,
			ENDS_ON,
			"2027-05-01",
			"2027-05-31",
			"mandatory",
		]) {
			expect(text).not.toContain(bound);
		}
		expect(text).not.toMatch(/params|Failed query/i);
	}

	/** The failure was reported, in the summary's words only. */
	function expectSanitizedOutput(code: string) {
		expectNoBoundValues(harness.output);
		expect(printed(harness.output)).toContain(`code: '${code}'`);
	}

	/** What `run` rejects with; it carries a SQLSTATE at most. */
	async function rejectionOf(run: () => Promise<unknown>) {
		const rejected = await run().then(
			() => null,
			(error: unknown) => error,
		);
		expect(rejected).toBeInstanceOf(Error);
		expectNoBoundValues([rejected]);
		const error = rejected as Error & { detail?: unknown; params?: unknown };
		expect(error.cause).toBeUndefined();
		expect(error.detail).toBeUndefined();
		expect(error.params).toBeUndefined();
		return error;
	}

	/** Judges the maternity protection review list, as the review inbox does. */
	const judgeReviews = (now: Instant) =>
		maternityProtectionReviewList.judge(
			statutoryReviewListContext(db, {
				organizationId: org.id,
				timezone: org.timezone,
				now,
			}),
		);

	it("names nothing of a refused record or void", async () => {
		const results = await whileWritesFail(async () => [
			await recordMaternityWorkBanAction(period()),
			await voidMaternityProtectionRecordAction({ employeeId: employee.employeeId, recordId }),
		]);
		for (const result of results) {
			expect(result).toMatchObject({ success: false, code: "DatabaseError" });
		}
		expectNoBoundValues(results);
		expectSanitizedOutput("23514");
		// The span and the action's console line did report a failure.
		expect(printed(harness.output)).toContain("[ServerAction Error]");
		expect(printed(harness.output)).toContain("MaternityProtectionFailure");
	});

	it("names nothing of a failed admin or self-service read", async () => {
		const results = await whileTableMissing("employee_maternity_protection", async () => {
			const listed = await listMaternityProtectionRecordsAction({
				employeeId: employee.employeeId,
			});
			harness.caller = {
				userId: employee.userId,
				activeOrganizationId: org.id,
				membershipRole: "member",
				employee: { id: employee.employeeId, role: "employee" },
			};
			return [listed, await listOwnMaternityProtectionRecordsAction()];
		});
		for (const result of results) {
			expect(result).toMatchObject({ success: false, code: "DatabaseError" });
		}
		expectSanitizedOutput("42P01");
	});

	it("names nothing when publishing, judging or editing shifts cannot read the records", async () => {
		const shift = (date: string, status: "draft" | "published") =>
			seed.shift(org, employee, {
				subareaId,
				creatorUserId: owner.userId,
				date,
				startTime: "08:00",
				endTime: "14:00",
				status,
			});
		await shift("2027-03-04", "draft");
		const published = await shift("2027-03-02", "published");
		const results = await whileTableMissing("employee_maternity_protection", async () => [
			await publishShifts(WEEK),
			await getScheduleComplianceSummary(WEEK),
			await upsertShift({
				id: published,
				employeeId: employee.employeeId,
				subareaId,
				date: "2027-03-01",
				startTime: "08:00",
				endTime: "14:00",
			}),
		]);
		for (const result of results) expect(result).toMatchObject({ success: false });
		expectSanitizedOutput("42P01");
		const reported = harness.output.filter(
			(value) => value === "Maternity protection query failed",
		);
		expect(reported.length).toBeGreaterThanOrEqual(results.length);
	});

	it("names nothing when clock-out cannot read the records, and still answers", async () => {
		const work = await seed.work(org, employee, "2027-03-04", "09:00", 150);
		const warnings = await whileTableMissing("employee_maternity_protection", () =>
			checkWorkRestrictionsAfterClockOut({
				organizationId: org.id,
				employeeId: employee.employeeId,
				workPeriodIds: [work.id],
				work,
			}),
		);
		expect(warnings).toEqual([]);
		expectSanitizedOutput("42P01");
	});

	it("rejects every module read and write with a value-free failure", async () => {
		const scope = { organizationId: org.id, employeeId: employee.employeeId };
		await whileTableMissing("employee_maternity_protection", async () => {
			const failures = [
				() => listMaternityProtectionRecords(db, scope),
				() => readMaternityProtectionRecordsForExport(db, scope),
				() =>
					loadActiveProtection(db, {
						organizationId: org.id,
						employeeIds: [employee.employeeId],
						range: { from: STARTS_ON, until: ENDS_ON },
					}),
				() =>
					recordMaternityLimitsPeriod(db, {
						organizationId: org.id,
						employeeId: employee.employeeId,
						actorUserId: owner.userId,
						startsOn: STARTS_ON,
						endsOn: ENDS_ON,
					}),
				() =>
					recordMaternityWorkBan(db, {
						...period(),
						organizationId: org.id,
						actorUserId: owner.userId,
					}),
				() => voidMaternityProtectionRecord(db, { ...scope, recordId, actorUserId: owner.userId }),
			];
			for (const failure of failures) {
				expect(await rejectionOf(failure)).toMatchObject({ code: "42P01" });
			}
		});
		// The lock takes no table: any refused statement stands in.
		const refusing = {
			execute: () =>
				db.transaction(async (tx) => {
					await tx.execute("select missing_column");
				}),
		};
		await rejectionOf(() =>
			holdProtectionRecords(refusing as never, org.id, [employee.employeeId]),
		);
		expectNoBoundValues(harness.output);
	});

	it("names nothing of a refused or unreadable willingness event (#2116)", async () => {
		const waivable = await recordMaternityWorkBan(db, {
			...period(),
			organizationId: org.id,
			actorUserId: owner.userId,
			banKind: "waivable",
		});
		clock.now = "2027-02-01T09:00:00Z";
		try {
			const table = "employee_maternity_willingness_event";
			const asEmployee = () => {
				harness.caller = {
					userId: employee.userId,
					activeOrganizationId: org.id,
					membershipRole: "member",
					employee: { id: employee.employeeId, role: "employee" },
				};
			};
			const attempts = async () => {
				asOwner();
				const attested = await attestWillingnessAction({
					employeeId: employee.employeeId,
					recordId: waivable.id,
					eventKind: "declaration",
					effectiveAt: { date: "2027-05-10", time: "08:00" },
				});
				const listed = await listMaternityProtectionRecordsAction({
					employeeId: employee.employeeId,
				});
				asEmployee();
				return [
					attested,
					await recordOwnWillingnessAction({ recordId: waivable.id, eventKind: "declaration" }),
					listed,
				];
			};
			const refused = await whileWritesFail(attempts, table);
			expect(refused).toMatchObject([
				{ success: false, code: "DatabaseError" },
				{ success: false, code: "DatabaseError" },
				{ success: true },
			]);
			expectNoBoundValues(refused.slice(0, 2));
			expectSanitizedOutput("23514");

			const scope = { organizationId: org.id, employeeId: employee.employeeId };
			const event = {
				...scope,
				recordId: waivable.id,
				actorUserId: owner.userId,
				eventKind: "declaration" as const,
			};
			await whileTableMissing(table, async () => {
				for (const result of await attempts()) {
					expect(result).toMatchObject({ success: false, code: "DatabaseError" });
				}
				for (const failure of [
					() => loadWillingnessEvents(db, org.id, [waivable.id]),
					() => readWillingnessEventsForExport(db, scope),
					() => recordOwnWillingness(db, event),
					() => attestWillingness(db, { ...event, effectiveAt: null }),
					() =>
						loadActiveProtection(db, {
							organizationId: org.id,
							employeeIds: [employee.employeeId],
						}),
				]) {
					expect(await rejectionOf(failure)).toMatchObject({ code: "42P01" });
				}
			});
			expectNoBoundValues(harness.output);
			expect(printed(harness.output)).not.toContain(waivable.id);
			expect(printed(harness.output)).not.toMatch(/2027-05-10|declaration|attestation/);
		} finally {
			clock.now = null;
		}
	});

	it("names nothing of a refused or unreadable evening exception (#2119)", async () => {
		clock.now = "2027-02-25T09:00:00Z";
		try {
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
			const work = await seed.work(org, employee, "2027-02-24", "18:00", 150);
			const now = parseInstant(clock.now);
			const items = await loadExceptionReviews(
				db,
				{ organizationId: org.id, now },
				"maternity_evening_exception",
			);
			const acknowledge = () =>
				acknowledgeEveningException(db, {
					organizationId: org.id,
					actorUserId: owner.userId,
					now,
					target: {
						employeeId: employee.employeeId,
						subjectKey: items[0].subjectKey,
						periodStart: items[0].periodStart,
					},
					expectedFingerprint: items[0].inputFingerprint,
					evidence: {
						willingness: true,
						medicalClearance: true,
						loneWorkRiskRuledOut: true,
						applicationReceivedOn: "2027-02-20",
					},
				});
			const end = () => recordEveningEnding(db, { ...scope, endingKind: "refusal" });
			const refused = async (run: () => Promise<unknown>, code: string) => {
				expect(await rejectionOf(run)).toMatchObject({ code });
			};
			await whileWritesFail(() => refused(acknowledge, "23514"), "contract_review_acknowledgement");
			await whileWritesFail(() => refused(end, "23514"), "employee_maternity_evening_ending");
			const { id: endingId } = await end();
			const withdraw = () => withdrawEveningEnding(db, { ...scope, endingId });
			for (const table of [
				"contract_review_acknowledgement",
				"employee_maternity_evening_ending",
			]) {
				await whileTableMissing(table, async () => {
					const reads = [
						acknowledge,
						() => judgeReviews(now),
						...(table === "contract_review_acknowledgement"
							? [() => readEveningExceptionsForExport(db, scope)]
							: [
									end,
									withdraw,
									() => listEveningEndings(db, scope),
									() => readEveningEndingsForExport(db, scope),
								]),
					];
					for (const read of reads) await refused(read, "42P01");
				});
			}
			expectNoBoundValues(harness.output);
			expect(printed(harness.output)).not.toContain(work.id);
			expect(printed(harness.output)).not.toContain(endingId);
			expect(printed(harness.output)).not.toMatch(/2027-02-20|2027-02-24|evening_work|refusal|v1:/);
		} finally {
			clock.now = null;
		}
	});

	it("names nothing of a refused or unreadable authorization (#2121)", async () => {
		clock.now = "2027-02-25T09:00:00Z";
		try {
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
			const record = () =>
				recordMaternityAuthorization(db, {
					...scope,
					coversOvertime: true,
					coversNightWork: true,
					authority: "Bezirksregierung Teststadt",
					decidedOn: "2027-02-20",
					validFrom: "2027-02-21",
					validUntil: "2027-02-27",
				});
			const refused = async (run: () => Promise<unknown>, code: string) => {
				expect(await rejectionOf(run)).toMatchObject({ code });
			};
			await whileWritesFail(() => refused(record, "23514"), "employee_maternity_authorization");
			const { id } = await record();
			await whileTableMissing("employee_maternity_authorization", async () => {
				for (const run of [
					record,
					() => voidMaternityAuthorization(db, { ...scope, authorizationId: id }),
					() => listMaternityAuthorizations(db, scope),
					() => readMaternityAuthorizationsForExport(db, scope),
					() =>
						loadActiveAuthorizations(db, {
							organizationId: org.id,
							employeeIds: [employee.employeeId],
						}),
				]) {
					await refused(run, "42P01");
				}
			});
			expectNoBoundValues(harness.output);
			expect(printed(harness.output)).not.toContain(id);
			expect(printed(harness.output)).not.toMatch(/Bezirksregierung|2027-02-2[017]/);
		} finally {
			clock.now = null;
		}
	});

	it("names nothing of a refused or unreadable Sunday exception (#2120)", async () => {
		clock.now = "2027-02-25T09:00:00Z";
		try {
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
			const work = await seed.work(org, employee, "2027-02-21", "09:00", 150);
			const now = parseInstant(clock.now);
			const items = await loadExceptionReviews(
				db,
				{ organizationId: org.id, now },
				"maternity_sunday_holiday_exception",
			);
			const acknowledge = () =>
				acknowledgeSundayHolidayException(db, {
					organizationId: org.id,
					actorUserId: owner.userId,
					now,
					target: {
						employeeId: employee.employeeId,
						subjectKey: items[0].subjectKey,
						periodStart: items[0].periodStart,
					},
					expectedFingerprint: items[0].inputFingerprint,
					evidence: { willingness: true, loneWorkRiskRuledOut: true, arbzgGround: "abs_1_nr_3" },
				});
			const refused = async (run: () => Promise<unknown>, code: string) => {
				expect(await rejectionOf(run)).toMatchObject({ code });
			};
			await whileWritesFail(() => refused(acknowledge, "23514"), "contract_review_acknowledgement");
			const list = () => judgeReviews(now);
			await whileTableMissing("contract_review_acknowledgement", async () => {
				for (const read of [
					acknowledge,
					list,
					() => readSundayHolidayExceptionsForExport(db, scope),
				]) {
					await refused(read, "42P01");
				}
			});
			// Holidays are read for protected employees only.
			await whileTableMissing("holiday_assignment", async () => {
				for (const read of [acknowledge, list]) await refused(read, "42P01");
			});
			expectNoBoundValues(harness.output);
			expect(printed(harness.output)).not.toContain(work.id);
			expect(printed(harness.output)).not.toContain(employee.employeeId);
			expect(printed(harness.output)).not.toMatch(/2027-02-21|sunday_holiday_work|abs_1|v1:/);
		} finally {
			clock.now = null;
		}
	});

	describe("documenting an exception (#2217)", () => {
		/**
		 * A Sunday and an evening finding to document, each as the admin was shown it: by the command,
		 * or by its action as the owner. Either may name another employee instead.
		 */
		async function documentingBoth() {
			clock.now = "2027-02-25T09:00:00Z";
			await recordMaternityLimitsPeriod(db, {
				organizationId: org.id,
				employeeId: employee.employeeId,
				actorUserId: owner.userId,
				startsOn: "2027-02-01",
				endsOn: "2027-06-30",
			});
			await seed.work(org, employee, "2027-02-21", "09:00", 150);
			await seed.work(org, employee, "2027-02-24", "18:00", 150);
			const now = parseInstant(clock.now);
			const reviews = { organizationId: org.id, now };
			const [sunday] = await loadExceptionReviews(
				db,
				reviews,
				"maternity_sunday_holiday_exception",
			);
			const [evening] = await loadExceptionReviews(db, reviews, "maternity_evening_exception");
			const target = (item: typeof sunday | typeof evening, employeeId: string) => ({
				employeeId,
				subjectKey: item.subjectKey,
				periodStart: item.periodStart,
			});
			const request = (item: typeof sunday | typeof evening, employeeId: string) => ({
				organizationId: org.id,
				actorUserId: owner.userId,
				now,
				target: target(item, employeeId),
				expectedFingerprint: item.inputFingerprint,
			});
			const sundayConditions = {
				willingness: true,
				loneWorkRiskRuledOut: true,
				arbzgGround: "abs_1_nr_3",
			} as const;
			const eveningConditions = {
				willingness: true,
				medicalClearance: true,
				loneWorkRiskRuledOut: true,
				applicationReceivedOn: "2027-02-20",
			};
			return [
				{
					direct: (database: typeof db, employeeId = employee.employeeId) =>
						acknowledgeSundayHolidayException(database, {
							...request(sunday, employeeId),
							evidence: sundayConditions,
						}),
					viaAction: (employeeId: string) =>
						acknowledgeSundayHolidayExceptionAction({
							...target(sunday, employeeId),
							expectedFingerprint: sunday.inputFingerprint,
							...sundayConditions,
						}),
				},
				{
					direct: (database: typeof db, employeeId = employee.employeeId) =>
						acknowledgeEveningException(database, {
							...request(evening, employeeId),
							evidence: eveningConditions,
						}),
					viaAction: (employeeId: string) =>
						acknowledgeEveningExceptionAction({
							...target(evening, employeeId),
							expectedFingerprint: evening.inputFingerprint,
							...eveningConditions,
						}),
				},
			];
		}

		async function expectNothingRecorded(organizationIds = [org.id]) {
			const { rows } = await admin.query(
				`select
					(select count(*) from contract_review_acknowledgement
						where organization_id = any($1))::int as acknowledgements,
					(select count(*) from audit_log where organization_id = any($1)
						and action = 'statutory.protection_exception_recorded')::int as audited`,
				[organizationIds],
			);
			expect(rows).toEqual([{ acknowledgements: 0, audited: 0 }]);
		}

		afterEach(() => {
			clock.now = null;
		});

		it("names nothing when it cannot read whether the employee is the organization's", async () => {
			for (const document of await documentingBoth()) {
				const error = await rejectionOf(() => document.direct(whileEmployeeUnreadable(db)));
				expect(error).toMatchObject({ name: "MaternityProtectionFailure", code: "42883" });
			}
			expectSanitizedOutput("42883");
			expect(printed(harness.output)).not.toMatch(/2027-02-2[014]|v1:|abs_1|shift:|work:/);
			await expectNothingRecorded();
		});

		it("takes the acknowledgement back when its audit entry cannot be written", async () => {
			const documenting = await documentingBoth();
			await whileWritesFail(async () => {
				for (const document of documenting) {
					expect(await rejectionOf(() => document.direct(db))).toMatchObject({ code: "23514" });
				}
			}, "audit_log");
			expectSanitizedOutput("23514");
			await expectNothingRecorded();
		});

		it("refuses an employee of another organization as not found, naming no employee", async () => {
			const other = await fx.organization("b");
			const foreign = await fx.employee(other, "foreign");
			const documenting = await documentingBoth();
			for (const document of documenting) {
				const rejected = await document.direct(db, foreign.employeeId).then(
					() => null,
					(error: unknown) => error,
				);
				expect(rejected).toMatchObject({
					_tag: "NotFoundError",
					message: "Employee not found",
					entityType: "employee",
				});
				expect(printed([rejected])).not.toContain(foreign.employeeId);
				const result = await document.viaAction(foreign.employeeId);
				expect(result).toMatchObject({ success: false, code: "NotFoundError" });
				expect(printed([result])).not.toContain(foreign.employeeId);
			}
			expect(printed(harness.output)).not.toContain(foreign.employeeId);
			await expectNothingRecorded([org.id, other.id]);
		});
	});

	describe("an employee of another organization (#2223)", () => {
		afterEach(() => {
			clock.now = null;
		});

		/** What anyone wrote or audited for the organizations, to compare before and after. */
		async function recorded(organizationIds: readonly string[], employeeId: string) {
			const { rows } = await admin.query(
				`select
					(select count(*) from employee_maternity_protection where employee_id = $2)::int as records,
					(select count(*) from employee_maternity_authorization where employee_id = $2)::int
						as authorizations,
					(select count(*) from employee_maternity_evening_ending where employee_id = $2)::int
						as endings,
					(select count(*) from audit_log where organization_id = any($1))::int as audited`,
				[organizationIds, employeeId],
			);
			return rows[0];
		}

		it("refuses every protection read and write as not found, naming no employee", async () => {
			clock.now = "2027-02-25T09:00:00Z";
			const other = await fx.organization("b");
			const foreign = await fx.employee(other, "foreign");
			const employeeId = foreign.employeeId;
			const scope = { organizationId: org.id, employeeId, actorUserId: owner.userId };
			const period = { startsOn: "2027-05-01", endsOn: "2027-05-31" };
			const authorization = {
				coversOvertime: true,
				coversNightWork: false,
				authority: "Bezirksregierung Teststadt",
				decidedOn: "2027-02-20",
				validFrom: "2027-02-21",
				validUntil: "2027-02-27",
			};
			const before = await recorded([org.id, other.id], employeeId);
			const attempts: {
				readonly direct?: () => Promise<unknown>;
				readonly viaAction: () => Promise<unknown>;
			}[] = [
				{
					direct: () => recordMaternityWorkBan(db, { ...scope, ...period, banKind: "mandatory" }),
					viaAction: () =>
						recordMaternityWorkBanAction({ employeeId, ...period, banKind: "mandatory" }),
				},
				{
					direct: () => recordMaternityLimitsPeriod(db, { ...scope, ...period }),
					viaAction: () => recordMaternityLimitsPeriodAction({ employeeId, ...period }),
				},
				{ viaAction: () => listMaternityProtectionRecordsAction({ employeeId }) },
				{
					direct: () => recordMaternityAuthorization(db, { ...scope, ...authorization }),
					viaAction: () => recordMaternityAuthorizationAction({ employeeId, ...authorization }),
				},
				{
					direct: () => listMaternityAuthorizations(db, scope),
					viaAction: () => listMaternityAuthorizationsAction({ employeeId }),
				},
				{
					direct: () => recordEveningEnding(db, { ...scope, endingKind: "refusal" }),
					viaAction: () => recordEveningEndingAction({ employeeId, endingKind: "refusal" }),
				},
				{
					direct: () => listEveningEndings(db, scope),
					viaAction: () => listEveningEndingsAction({ employeeId }),
				},
			];
			for (const attempt of attempts) {
				if (attempt.direct) {
					const rejected = await attempt.direct().then(
						() => null,
						(error: unknown) => error,
					);
					expect(rejected).toBeInstanceOf(NotFoundError);
					expect(rejected).toMatchObject({
						message: "Employee not found",
						entityType: "employee",
					});
					expect(printed([rejected])).not.toContain(employeeId);
				}
				// The action's result names no `entityId` either way: its log line holds the error itself.
				harness.output.length = 0;
				const result = await attempt.viaAction();
				expect(result).toMatchObject({
					success: false,
					code: "NotFoundError",
					error: "Employee not found",
				});
				expect(printed([result])).not.toContain(employeeId);
				const logged = printed(harness.output);
				expect(logged).toContain("[ServerAction Error]");
				expect(logged).toContain("NotFoundError");
				expect(logged).not.toContain(employeeId);
			}
			expect(await recorded([org.id, other.id], employeeId)).toEqual(before);
		});
	});

	it("names no protected employee when the contributor's other reads fail", async () => {
		const preferences = await loadOrganizationStatutoryPreferences(db, org.id);
		await whileTableMissing("shift", () =>
			rejectionOf(() =>
				maternityScheduleContributor.evaluate({
					db,
					organizationId: org.id,
					timezone: org.timezone,
					window: { start: WEEK.startDate, endExclusive: WEEK.endDateExclusive },
					employeeIds: [employee.employeeId],
					proposedShifts: [],
					replacesShiftId: null,
					preferences,
					now: parseInstant("2027-03-01T09:00:00Z"),
				}),
			),
		);
		expectSanitizedOutput("42P01");
	});

	it("keeps expected refusals as they are", async () => {
		const missing = crypto.randomUUID();
		expect(
			await voidMaternityProtectionRecordAction({
				employeeId: employee.employeeId,
				recordId: missing,
			}),
		).toMatchObject({ success: false, code: "NotFoundError", error: "Record not found" });
		expect(await recordMaternityWorkBanAction({ ...period(), endsOn: "2027-04-30" })).toMatchObject(
			{ success: false, refusal: "statutory_invalid_range" },
		);
		for (const error of [
			new NotFoundError({ message: "gone", entityType: "statutory_context" }),
			new ValidationError({ message: "no", refusal: "statutory_invalid_range" }),
		]) {
			await expect(withoutBoundValues("test", () => Promise.reject(error))).rejects.toBe(error);
		}
	});
});
