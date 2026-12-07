/**
 * #2212: the documenting command (real PostgreSQL). A fake review projection, bound through
 * `defineDocumentation`, proves the rules every monitor shares: what is recorded, the order of the
 * checks, the refusals, and the write policy around them. Per-monitor suites test only what is their
 * own.
 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { employee } from "@/db/schema";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import {
	type FixtureEmployee,
	type FixtureOrganization,
	statutoryFixture,
} from "@/test/statutory-fixtures";
import { insertStatutoryAcknowledgement, listStatutoryAcknowledgements } from "../acknowledgements";
import { acknowledgeArbzgWorkingTimeFinding } from "../arbzg-working-time/monitor";
import type { StatutoryFinding } from "../finding";
import { acknowledgeMinijobExceedance } from "../minijob/acknowledge-minijob-exceedance";
import {
	acknowledgeOnCallOutsideFrame,
	acknowledgeOnCallShortNotice,
} from "../on-call/acknowledge";
import type { Acknowledgeability, StatutoryReviewProjection } from "../review-projection";
import { acknowledgeShortTermBerufsmaessigkeit } from "../short-term/monitor";
import { acknowledgeSundayRestFinding } from "../sunday-rest/acknowledge";
import { acknowledgeWorkingStudentFinding } from "../working-student/views";
import { acknowledgeMinorContractorReview } from "../youth/minor-contractor-review";
import { acknowledgeYouthSectorException } from "../youth/sector-exception-review";
import { defineDocumentation, type FreeTextEvidence } from "./define-documentation";
import { type DocumentationRefusalCode, refuseDocumentation } from "./refusals";
import {
	type DocumentationWritePolicy,
	type DocumentationWriter,
	ordinaryWritePolicy,
} from "./write-policy";

interface FakeTarget {
	readonly employeeId: string;
	/** What the request names; the projection decides the subject. */
	readonly lookup: string;
}

interface FakeEvaluation {
	readonly finding: StatutoryFinding;
	readonly acknowledgeability?: Acknowledgeability;
}

describe("documenting a finding (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2212dc");
	let org: FixtureOrganization;
	let owner: FixtureEmployee;
	let worker: FixtureEmployee;
	const now = parseInstant("2027-03-02T11:00:00Z");

	beforeEach(async () => {
		await fx.cleanup();
		org = await fx.organization("a");
		owner = await fx.employee(org, "owner", { role: "admin" });
		worker = await fx.employee(org, "worker");
	});
	afterAll(fx.cleanup);

	const findingOf = (overrides: Partial<StatutoryFinding> = {}): StatutoryFinding => ({
		id: "fake-finding",
		organizationId: org.id,
		employeeId: worker.employeeId,
		domain: "youth_protection",
		kind: "fake_night_work",
		severity: "warning",
		subjectKey: "shift:server",
		periodStart: "2027-03-01",
		periodEnd: "2027-03-02",
		legalReference: "§ 0 Test",
		summary: {},
		adminDetail: null,
		inputFingerprint: "v1:server",
		acknowledgementKind: "jarbschg_sector_exception",
		...overrides,
	});

	/** A projection that judges whatever `judge` says, counting its calls. */
	function fakeProjection(judge: (target: FakeTarget) => FakeEvaluation | null) {
		const calls: FakeTarget[] = [];
		const projection: StatutoryReviewProjection<FakeTarget, FakeEvaluation> = {
			reviewDomain: "youth_apprentice",
			rejudge: async (_ctx, target) => {
				calls.push(target);
				return judge(target);
			},
			acknowledgeable: (evaluation) =>
				evaluation.acknowledgeability ?? { status: "acknowledgeable" },
		};
		return { projection, calls };
	}

	const recorded = () => listStatutoryAcknowledgements(db, { organizationId: org.id });

	/** The database on its real connections, logging every statement it runs. */
	function loggingDb() {
		const statements: string[] = [];
		const logged = drizzle({
			client: db.$client,
			schema: db._.fullSchema,
			logger: { logQuery: (query) => statements.push(query) },
		});
		return { db: logged, statements };
	}

	const request = (overrides: { expectedFingerprint?: string; reason?: string } = {}) => ({
		organizationId: org.id,
		actorUserId: owner.userId,
		now,
		target: { employeeId: worker.employeeId, lookup: "what-the-request-says" },
		expectedFingerprint: overrides.expectedFingerprint ?? "v1:server",
		evidence: { reason: overrides.reason ?? "Hospitality", legalNote: "§ 14 Abs. 2" },
	});

	it("records the subject and fingerprint the server judged, never the request's", async () => {
		const { projection, calls } = fakeProjection(() => ({ finding: findingOf() }));
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection,
		});

		const record = await document(db, request());

		expect(calls).toEqual([{ employeeId: worker.employeeId, lookup: "what-the-request-says" }]);
		expect(record).toMatchObject({
			employeeId: worker.employeeId,
			kind: "jarbschg_sector_exception",
			findingKind: "fake_night_work",
			subjectKey: "shift:server",
			inputFingerprint: "v1:server",
			acknowledgedBy: owner.userId,
			reason: "Hospitality",
			legalNote: "§ 14 Abs. 2",
		});
		expect(await recorded()).toEqual([record]);
	});

	it("refuses a finding that is gone, has no acknowledgement subject or is of another kind as not found, writing nothing", async () => {
		const judged: (FakeEvaluation | null)[] = [
			null,
			{ finding: findingOf({ acknowledgementKind: null }) },
			{ finding: findingOf({ acknowledgementKind: "jarbschg_minor_contractor_review" }) },
		];
		for (const evaluation of judged) {
			const { projection } = fakeProjection(() => evaluation);
			const document = defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection,
			});
			await expect(document(db, request())).rejects.toMatchObject({
				_tag: "ValidationError",
				refusal: "statutory_finding_not_found",
			});
		}
		expect(await recorded()).toEqual([]);
	});

	it("refuses an employee of another organization before anything is judged", async () => {
		const other = await fx.organization("b");
		const foreign = await fx.employee(other, "foreign");
		const { projection, calls } = fakeProjection(() => ({
			finding: findingOf({ organizationId: other.id, employeeId: foreign.employeeId }),
		}));
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection,
		});

		await expect(
			document(db, {
				...request(),
				target: { employeeId: foreign.employeeId, lookup: "x" },
			}),
		).rejects.toMatchObject({ _tag: "NotFoundError", entityType: "employee" });
		expect(calls).toEqual([]);
		expect(await recorded()).toEqual([]);
		expect(await listStatutoryAcknowledgements(db, { organizationId: other.id })).toEqual([]);
	});

	it("refuses a fingerprint other than the one the admin was shown as changed, writing nothing", async () => {
		const { projection } = fakeProjection(() => ({ finding: findingOf() }));
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection,
		});

		await expect(
			document(db, request({ expectedFingerprint: "v1:what-was-shown" })),
		).rejects.toMatchObject({ refusal: "statutory_finding_changed" });
		expect(await recorded()).toEqual([]);
	});

	it("names the monitor's field on the shared refusals", async () => {
		const gone = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection: fakeProjection(() => null).projection,
			fields: { findingNotFound: "subjectKey", findingChanged: "expectedFingerprint" },
		});
		const changed = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection: fakeProjection(() => ({ finding: findingOf() })).projection,
			fields: { findingNotFound: "subjectKey", findingChanged: "expectedFingerprint" },
		});

		await expect(gone(db, request())).rejects.toMatchObject({
			refusal: "statutory_finding_not_found",
			field: "subjectKey",
		});
		await expect(changed(db, request({ expectedFingerprint: "v1:x" }))).rejects.toMatchObject({
			refusal: "statutory_finding_changed",
			field: "expectedFingerprint",
		});
	});

	describe("a finding that is not acknowledgeable", () => {
		// Monitor codes the engine never refuses with itself, so each refusal names its step.
		const refusalWhen = {
			before_fingerprint: "minijob_exceedance_not_acknowledgeable",
			after_fingerprint: "maternity_sunday_holiday_substitute_day",
		} as const satisfies Record<string, DocumentationRefusalCode>;
		const notAcknowledgeable = (
			appliesOnWrite: "before_fingerprint" | "after_fingerprint",
		): Acknowledgeability => ({
			status: "not_acknowledgeable",
			refusal: refusalWhen[appliesOnWrite],
			message: "Cannot be acknowledged",
			field: "month",
			appliesOnWrite,
		});
		const documentWith = (acknowledgeability: Acknowledgeability) =>
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => ({ finding: findingOf(), acknowledgeability })).projection,
			});

		it("is refused whatever fingerprint was shown, writing nothing", async () => {
			for (const appliesOnWrite of ["before_fingerprint", "after_fingerprint"] as const) {
				await expect(
					documentWith(notAcknowledgeable(appliesOnWrite))(db, request()),
				).rejects.toMatchObject({ refusal: refusalWhen[appliesOnWrite], field: "month" });
			}
			expect(await recorded()).toEqual([]);
		});

		it("wins over a changed fingerprint before it, and loses to it after it", async () => {
			await expect(
				documentWith(notAcknowledgeable("before_fingerprint"))(
					db,
					request({ expectedFingerprint: "v1:x" }),
				),
			).rejects.toMatchObject({ refusal: refusalWhen.before_fingerprint });
			await expect(
				documentWith(notAcknowledgeable("after_fingerprint"))(
					db,
					request({ expectedFingerprint: "v1:x" }),
				),
			).rejects.toMatchObject({ refusal: "statutory_finding_changed" });
			expect(await recorded()).toEqual([]);
		});
	});

	it("holds the order when several checks fail at once", async () => {
		const other = await fx.organization("b");
		const foreign = await fx.employee(other, "foreign");
		const invalid = () => {
			throw refuseDocumentation("statutory_invalid_subject", "Choose a Monday", "weekStart");
		};
		// Codes the engine never refuses with itself, one per step, so each refusal names its step.
		const prepareRefuses = () => {
			throw refuseDocumentation("maternity_evening_ended", "The shown total moved");
		};
		const after: Acknowledgeability = {
			status: "not_acknowledgeable",
			refusal: "maternity_sunday_holiday_substitute_day",
			message: "No substitute day",
			appliesOnWrite: "after_fingerprint",
		};

		// The request check comes first, before the organization's.
		const { projection: anything, calls } = fakeProjection(() => ({ finding: findingOf() }));
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: anything,
				checkRequest: invalid,
			})(db, { ...request(), target: { employeeId: foreign.employeeId, lookup: "x" } }),
		).rejects.toMatchObject({ refusal: "statutory_invalid_subject", field: "weekStart" });
		// Then the organization, before a finding that is gone.
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => null).projection,
			})(db, { ...request(), target: { employeeId: foreign.employeeId, lookup: "x" } }),
		).rejects.toMatchObject({ _tag: "NotFoundError" });
		// A finding that is gone, before a changed fingerprint.
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => null).projection,
			})(db, request({ expectedFingerprint: "v1:x" })),
		).rejects.toMatchObject({ refusal: "statutory_finding_not_found" });
		// Not acknowledgeable after the fingerprint, before `prepare`.
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => ({ finding: findingOf(), acknowledgeability: after }))
					.projection,
				prepare: prepareRefuses,
			})(db, request()),
		).rejects.toMatchObject({ refusal: "maternity_sunday_holiday_substitute_day" });
		// A changed fingerprint, before `prepare`.
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: anything,
				prepare: prepareRefuses,
			})(db, request({ expectedFingerprint: "v1:x" })),
		).rejects.toMatchObject({ refusal: "statutory_finding_changed" });
		// And `prepare` last.
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: anything,
				prepare: prepareRefuses,
			})(db, request()),
		).rejects.toMatchObject({ refusal: "maternity_evening_ended" });
		expect(calls).toHaveLength(2);
		expect(await recorded()).toEqual([]);
	});

	it("refuses a blank reason before reading anything, writing nothing", async () => {
		const { projection, calls } = fakeProjection(() => ({ finding: findingOf() }));
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection,
		});
		const logged = loggingDb();

		for (const reason of ["", "   ", "\n\t "]) {
			await expect(document(logged.db, request({ reason }))).rejects.toMatchObject({
				_tag: "ValidationError",
				refusal: "statutory_reason_required",
				field: "reason",
			});
		}
		// Even for an employee of no organization: the reason is checked first.
		await expect(
			document(logged.db, {
				...request({ reason: " " }),
				target: { employeeId: "00000000-0000-4000-8000-000000000000", lookup: "x" },
			}),
		).rejects.toMatchObject({ refusal: "statutory_reason_required" });

		expect(logged.statements).toEqual([]);
		expect(calls).toEqual([]);
		expect(await recorded()).toEqual([]);
	});

	it("every free-text monitor refuses a blank reason before reading anything", async () => {
		const employeeId = worker.employeeId;
		const base = { organizationId: org.id, actorUserId: owner.userId, now };
		const blank = { reason: "  ", legalNote: "§ 0" };
		type Logged = ReturnType<typeof loggingDb>["db"];
		const monitors: Record<string, (database: Logged) => Promise<unknown>> = {
			arbzgWorkingTime: (database) =>
				acknowledgeArbzgWorkingTimeFinding(database, {
					...base,
					target: { employeeId, weekStart: "2027-03-01" },
					expectedFingerprint: "v1:shown",
					evidence: blank,
				}),
			workingStudent: (database) =>
				acknowledgeWorkingStudentFinding(database, {
					...base,
					target: {
						employeeId,
						findingKind: "working_student_lecture_week",
						weekStart: "2027-03-01",
					},
					expectedFingerprint: "v1:shown",
					evidence: blank,
				}),
			sundayRest: (database) =>
				acknowledgeSundayRestFinding(database, {
					...base,
					target: { employeeId, findingKind: "arbzg_free_sundays_annual", subjectKey: "year:2027" },
					expectedFingerprint: "v1:shown",
					evidence: blank,
				}),
			minijob: (database) =>
				acknowledgeMinijobExceedance(database, {
					...base,
					target: { employeeId, month: "2027-02" },
					expectedFingerprint: "v1:shown",
					evidence: { ...blank, shownTotalCents: 60_000 },
				}),
			shortTerm: (database) =>
				acknowledgeShortTermBerufsmaessigkeit(database, {
					...base,
					target: { employeeId, month: "2027-02" },
					expectedFingerprint: "v1:shown",
					evidence: { ...blank, shownTotalCents: 60_000 },
				}),
			onCallShortNotice: (database) =>
				acknowledgeOnCallShortNotice(database, {
					...base,
					target: { shiftId: "00000000-0000-4000-8000-000000000001" },
					expectedFingerprint: "v1:shown",
					evidence: blank,
				}),
			onCallOutsideFrame: (database) =>
				acknowledgeOnCallOutsideFrame(database, {
					...base,
					target: { shiftId: "00000000-0000-4000-8000-000000000001" },
					expectedFingerprint: "v1:shown",
					evidence: blank,
				}),
			youthSectorException: (database) =>
				acknowledgeYouthSectorException(database, {
					...base,
					target: {
						employeeId,
						findingKind: "jarbschg_saturday_work",
						subjectKey: "shift:x",
						periodStart: "2027-02-27",
					},
					expectedFingerprint: "v1:shown",
					evidence: blank,
				}),
			minorContractor: (database) =>
				acknowledgeMinorContractorReview(database, {
					...base,
					target: { employeeId, subjectKey: "engagement:unrecorded" },
					expectedFingerprint: "v1:shown",
					evidence: blank,
				}),
		};

		for (const [monitor, acknowledge] of Object.entries(monitors)) {
			const logged = loggingDb();
			await expect(acknowledge(logged.db), monitor).rejects.toMatchObject({
				refusal: "statutory_reason_required",
				field: "reason",
			});
			expect(logged.statements, monitor).toEqual([]);
		}
		expect(await recorded()).toEqual([]);
	});

	it("refuses a malformed request before a blank reason", async () => {
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => ({ finding: findingOf() })).projection,
				checkRequest: () => {
					throw refuseDocumentation("statutory_invalid_subject", "Choose a Monday", "weekStart");
				},
			})(db, request({ reason: " " })),
		).rejects.toMatchObject({ refusal: "statutory_invalid_subject" });
	});

	it("refuses a judged finding without subject key, writing nothing", async () => {
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection: fakeProjection(() => ({ finding: findingOf({ subjectKey: "  " }) })).projection,
		});

		await expect(document(db, request())).rejects.toMatchObject({
			refusal: "statutory_subject_required",
			field: "subjectKey",
		});
		expect(await recorded()).toEqual([]);
	});

	it("records a retry of the same revision once, and a new revision as a new row", async () => {
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection: fakeProjection(() => ({ finding: findingOf() })).projection,
			prepare: (_ctx, _evaluation, evidence: FreeTextEvidence & { shownTotal: string }) => ({
				reason: evidence.reason,
				metadata: { shownTotal: evidence.shownTotal },
				revision: evidence.shownTotal,
			}),
		});
		const withTotal = (shownTotal: string) => ({
			...request(),
			evidence: { reason: "Covered a sick colleague", shownTotal },
		});

		const first = await document(db, withTotal("60000"));
		const retry = await document(db, withTotal("60000"));
		const revised = await document(db, withTotal("61500"));

		expect(retry).toEqual(first);
		expect(revised.id).not.toBe(first.id);
		expect(revised.metadata).toEqual({ shownTotal: "61500" });
		expect((await recorded()).map((record) => record.id).sort()).toEqual(
			[first.id, revised.id].sort(),
		);
	});

	it("reads only inside the write policy", async () => {
		const events: string[] = [];
		let inside = false;
		const recording = new Proxy(db, {
			get(target, property, receiver) {
				const value = Reflect.get(target, property, receiver);
				if (typeof property !== "string" || !["select", "query", "insert"].includes(property)) {
					return value;
				}
				events.push(`${property}:${inside ? "inside" : "outside"}`);
				return value;
			},
		});
		const ordinary = ordinaryWritePolicy<FakeTarget>();
		const recordingPolicy: DocumentationWritePolicy<DocumentationWriter, FakeTarget, FakeTarget> = {
			async run(database, scope, target, body) {
				inside = true;
				try {
					return await ordinary.run(database, scope, target, body);
				} finally {
					inside = false;
				}
			},
		};
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection: {
				reviewDomain: "youth_apprentice",
				rejudge: async (ctx) => {
					await ctx.timezone();
					await ctx.db.select().from(employee).where(eq(employee.id, worker.employeeId));
					return { finding: findingOf() };
				},
			},
			write: recordingPolicy,
		});

		await document(recording, request());
		await expect(
			document(recording, {
				...request(),
				target: { employeeId: "00000000-0000-4000-8000-000000000000", lookup: "x" },
			}),
		).rejects.toMatchObject({ _tag: "NotFoundError" });

		expect(events.length).toBeGreaterThan(3);
		expect(events.filter((event) => event.endsWith(":outside"))).toEqual([]);

		// A refused request reads nothing at all.
		events.length = 0;
		await expect(
			defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => ({ finding: findingOf() })).projection,
				checkRequest: () => {
					throw refuseDocumentation("statutory_invalid_subject", "Choose a Monday", "weekStart");
				},
			})(recording, request()),
		).rejects.toMatchObject({ refusal: "statutory_invalid_subject" });
		expect(events).toEqual([]);
	});

	describe("under a transactional policy", () => {
		function transactional(
			afterRecord?: DocumentationWritePolicy<typeof db, FakeTarget, FakeTarget>["afterRecord"],
		): DocumentationWritePolicy<typeof db, FakeTarget, FakeTarget> {
			const ordinary = ordinaryWritePolicy<FakeTarget>();
			return {
				run: (database, scope, target, body) =>
					database.transaction((tx) => ordinary.run(tx, scope, target, body)),
				afterRecord,
			};
		}

		it("rolls back what was written when prepare or afterRecord throws", async () => {
			const projection = fakeProjection(() => ({ finding: findingOf() })).projection;
			await expect(
				defineDocumentation({
					acknowledgementKind: "jarbschg_sector_exception",
					projection,
					write: transactional(),
					prepare: async (ctx) => {
						// A write of its own before it fails: the transaction must take it back.
						await insertStatutoryAcknowledgement(ctx.db, {
							employeeId: worker.employeeId,
							kind: "jarbschg_sector_exception",
							findingKind: "fake_written_by_prepare",
							subjectKey: "shift:prepare",
							organizationId: org.id,
							actorUserId: owner.userId,
							inputFingerprint: "v1:prepare",
							reason: "Written before prepare failed",
						});
						throw new Error("prepare failed");
					},
				})(db, request()),
			).rejects.toThrow("prepare failed");
			await expect(
				defineDocumentation({
					acknowledgementKind: "jarbschg_sector_exception",
					projection,
					write: transactional(async () => {
						throw new Error("audit failed");
					}),
				})(db, request()),
			).rejects.toThrow("audit failed");
			expect(await recorded()).toEqual([]);
		});

		it("tells afterRecord a row was created only the first time", async () => {
			const afterRecord = vi.fn(async () => {});
			const document = defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => ({ finding: findingOf() })).projection,
				write: transactional(afterRecord),
			});

			const first = await document(db, request());
			await document(db, request());

			expect(afterRecord.mock.calls.map(([, record, created]) => [record.id, created])).toEqual([
				[first.id, true],
				[first.id, false],
			]);
		});

		it("audits a deduplicated retry, even a concurrent one, never a second time", async () => {
			const audited: string[] = [];
			const document = defineDocumentation({
				acknowledgementKind: "jarbschg_sector_exception",
				projection: fakeProjection(() => ({ finding: findingOf() })).projection,
				write: transactional(async (_ctx, record, created) => {
					if (created) audited.push(record.id);
				}),
			});

			// A double click: the second waits for the first's row, then finds it.
			const [first, second] = await Promise.all([document(db, request()), document(db, request())]);
			const retry = await document(db, request());

			expect(second).toEqual(first);
			expect(retry).toEqual(first);
			expect(audited).toEqual([first.id]);
			expect(await recorded()).toEqual([first]);
		});
	});

	it("keeps two finding kinds on one subject apart", async () => {
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection: fakeProjection((target) => ({
				finding: findingOf({ kind: target.lookup }),
			})).projection,
		});

		const night = await document(db, {
			...request(),
			target: { employeeId: worker.employeeId, lookup: "fake_night_work" },
		});
		const sunday = await document(db, {
			...request(),
			target: { employeeId: worker.employeeId, lookup: "fake_sunday_work" },
		});

		expect(night.id).not.toBe(sunday.id);
		expect(
			(await recorded()).map(({ findingKind, subjectKey }) => [findingKind, subjectKey]).sort(),
		).toEqual([
			["fake_night_work", "shift:server"],
			["fake_sunday_work", "shift:server"],
		]);
	});

	it("stores the constant reason of a fixed-reason evidence type", async () => {
		const document = defineDocumentation({
			acknowledgementKind: "jarbschg_sector_exception",
			projection: fakeProjection(() => ({ finding: findingOf() })).projection,
			prepare: (_ctx, _evaluation, evidence: { readonly confirmed: true }) => ({
				reason: "conditions_confirmed",
				metadata: { confirmed: evidence.confirmed },
			}),
		});

		const record = await document(db, { ...request(), evidence: { confirmed: true } });

		expect(record).toMatchObject({
			reason: "conditions_confirmed",
			legalNote: null,
			metadata: { confirmed: true },
		});
	});
});
