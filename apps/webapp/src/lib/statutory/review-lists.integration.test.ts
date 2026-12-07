/**
 * Registry-driven tests over every review list (spec #2224, real PostgreSQL): what holds for every
 * review domain is tested through `statutoryReviewLists`, so a newly registered domain is covered by
 * registering it.
 *
 * - The agreement test: every acknowledgeable subject a review list judges is judged alike by its
 *   review projection's `rejudge` of the subject's target (same finding id, input fingerprint and
 *   acknowledgeability), so what the inbox offers to acknowledge is what documenting it accepts.
 * - Presentation: every subject a review list judges, `review` and `monitor` alike, is an item with
 *   detail: no domain is unpresented.
 * - The horizon: every `planning_horizon` list lists and counts a finding in the subject holding the
 *   horizon's first day and its last day, and none in the first subject past its window.
 * - Completed work only: the working-time average lists and counts the current week and the seven
 *   before it, and no week before or after them.
 * - Protected values: whatever read fails while maternity protection is among the domains read,
 *   neither the failure nor a log names a protected employee or a value of hers.
 */
import { inspect } from "node:util";
import { Temporal } from "temporal-polyfill";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, pool } from "@/db";
import { parsePlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import { integrationAdminPool } from "@/test/integration-database";
import { type FixtureEmployee, statutoryFixture } from "@/test/statutory-fixtures";
import {
	STATUTORY_DOMAINS_NOW as now,
	statutoryDomainsFixture,
} from "./__tests__/statutory-domains-fixture";
import { evaluateArbzgWorkingTime } from "./arbzg-working-time/monitor";
import { recordStatutoryAcknowledgement } from "./acknowledgements";
import { acknowledgeabilityOf } from "./documenting/define-documentation";
import {
	recordMaternityLimitsPeriod,
	recordMaternityWorkBan,
} from "./maternity/protection-records";
import { loadEveningReviews } from "./maternity/testing/exception-reviews";
import { MaternityProtectionFailure } from "./maternity/value-free-failure";
import { minijobFixture } from "./minijob/__tests__/minijob-database-fixture";
import type { OnCallOrganization } from "./on-call/__tests__/on-call-fixture";
import {
	type StatutoryReviewDomain,
	statutoryLimitDomains,
	statutoryReviewDomains,
} from "./review-domains";
import {
	loadStatutoryReviewInbox,
	type StatutoryReviewInboxItem,
	statutoryReviewListContext,
} from "./review-inbox";
import { statutoryReviewLists } from "./review-lists";
import type { StatutoryReviewReadContext } from "./review-projection";
import { statutoryReviewWindow } from "./review-window";
import { shortTermFixture } from "./short-term/__tests__/short-term-fixture";
import { youthSeed } from "./youth/testing/youth-seed";

const logged = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/logger", () => {
	const write = (...args: unknown[]) => logged.push(...args);
	const logger = { error: write, warn: write, info: write, debug: write, child: () => logger };
	return { logger, createLogger: () => logger };
});

const timezone = "Europe/Berlin";
const today = plainDateAt(now, timezone);
const horizon = statutoryReviewWindow(today);
const FIRST_DAY = horizon.start;
const LAST_DAY = parsePlainDate(horizon.endExclusive).subtract({ days: 1 }).toString();

/** Every date from `from` to `through` (inclusive) whose ISO weekday is in `weekdays`. */
function datesOf(from: string, through: string, weekdays: readonly number[]): string[] {
	const dates: string[] = [];
	for (let day = parsePlainDate(from); day.toString() <= through; day = day.add({ days: 1 })) {
		if (weekdays.includes(day.dayOfWeek)) dates.push(day.toString());
	}
	return dates;
}

describe("every review list (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 300_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2225-lists");
	const domains = statutoryDomainsFixture(admin, fx);
	const youth = youthSeed(admin);

	beforeEach(async () => {
		await fx.cleanup();
		domains.reset();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});
	afterAll(fx.cleanup);

	it("names the domain it is registered under", () => {
		for (const domain of statutoryReviewDomains) {
			expect(statutoryReviewLists[domain].reviewDomain).toBe(domain);
		}
		expect(
			statutoryReviewDomains.filter(
				(domain) => statutoryReviewLists[domain].coverage === "completed_work_only",
			),
		).toEqual(["arbzg_working_time"]);
	});

	it("judges every acknowledgeable subject as its review projection's rejudge does, and presents every subject", async () => {
		const seed = await domains.seed("a");
		const org = seed.org;
		// Maternity protection: evening work of a protected employee in a limits period (#2119).
		const protectedEmployee = await fx.employee(org, "a-protected");
		await fx.membership(org, protectedEmployee, "member");
		await recordMaternityLimitsPeriod(db, {
			organizationId: org.id,
			employeeId: protectedEmployee.employeeId,
			actorUserId: seed.owner.userId,
			startsOn: "2026-11-01",
			endsOn: "2027-03-31",
		});
		await domains.shift(org, {
			employeeId: protectedEmployee.employeeId,
			date: "2026-11-25",
			startTime: "19:00",
			endTime: "22:00",
		});
		// … and Sunday work in a week with work-free days to substitute it (#2120).
		await domains.shift(org, {
			employeeId: protectedEmployee.employeeId,
			date: "2026-11-29",
			startTime: "10:00",
			endTime: "14:00",
		});
		// On-call: an evening call outside a frame of Monday mornings (#2134).
		const framed = await fx.employee(org, "a-framed", { contractType: "hourly" });
		await domains.onCall.onCallTerms(org, framed, {
			kind: "unspecified",
			from: "2026-11-01",
			frame: [{ weekday: 1, startMinute: 8 * 60, endMinute: 12 * 60 }],
		});
		await domains.shift(org, {
			employeeId: framed.employeeId,
			date: "2026-12-01",
			startTime: "18:00",
			endTime: "22:00",
			publishedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
			assignmentChangedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
		});
		// Youth: a minor contractor's engagement (#2022).
		const contractor = await fx.employee(org, "a-contractor", { birthday: "2011-05-01" });
		await youth.engagement(org, contractor, {
			kind: "contractor",
			from: "2026-09-01",
			until: null,
		});
		// ArbZG working-time average: a night worker's ten-hour nights over four weeks, through 2026-W46.
		const nights = await fx.employee(org, "a-nights", { birthday: "1990-01-01" });
		await domains.onCall.regularTerms(org, nights);
		await admin.query(
			`UPDATE employee_employment_history SET arbzg_night_worker = true WHERE employee_id = $1`,
			[nights.employeeId],
		);
		for (const date of datesOf("2026-10-19", "2026-11-13", [1, 2, 3, 4, 5])) {
			await domains.onCall.work(org, nights, { date, startTime: "21:00", endTime: "07:00" });
		}

		// Limits to act on. Minijob: 38 h of December shifts at 15 EUR/h, 570 EUR of the 603 EUR limit.
		for (const [date, endTime] of [
			["2026-12-01", "16:00"],
			["2026-12-02", "16:00"],
			["2026-12-03", "16:00"],
			["2026-12-04", "16:00"],
			["2026-12-07", "14:00"],
		] as const) {
			await domains.shift(org, {
				employeeId: seed.mini.employeeId,
				date,
				startTime: "08:00",
				endTime,
			});
		}
		// … and short-term: 70 work days for a prior employer this year, the whole allowance.
		await admin.query(
			`INSERT INTO employee_statutory_offset (organization_id, employee_id, offset_kind,
				valid_from_date, valid_until_date, count_value, note, created_by)
			 VALUES ($1, $2, 'prior_short_term_work_days', '2026-01-01', '2027-01-01', 70, 'Prior employer', $3)`,
			[org.id, seed.seasonal.employeeId, seed.owner.userId],
		);

		const ctx = statutoryReviewListContext(db, { organizationId: org.id, timezone, now });
		const rejudgeContext: StatutoryReviewReadContext = {
			db,
			organizationId: org.id,
			timezone: async () => timezone,
			now,
		};
		const agreedKinds = new Set<string>();
		const limitDomains: StatutoryReviewDomain[] = [];
		const judged: string[] = [];
		for (const domain of statutoryReviewDomains) {
			const { subjects } = await statutoryReviewLists[domain].judge(ctx);
			if (subjects.some((subject) => subject.listed === "monitor")) limitDomains.push(domain);
			judged.push(
				...subjects.map(({ listed, evaluation }) => `${listed} ${evaluation.finding.id}`),
			);
			const acknowledgeable = subjects.filter(
				(subject) => subject.acknowledgeability.status === "acknowledgeable",
			);
			for (const subject of acknowledgeable) agreedKinds.add(subject.evaluation.finding.kind);

			// Every domain is exercised: the fixture has a finding to document in each.
			expect(acknowledgeable.length, domain).toBeGreaterThan(0);
			for (const subject of acknowledgeable) {
				const { finding } = subject.evaluation;
				const documenting = subject.documenting;
				expect(documenting, `${domain} ${finding.kind}`).not.toBeNull();
				if (!documenting) continue;
				expect(documenting.projection.reviewDomain).toBe(domain);
				const rejudged = await documenting.projection.rejudge(rejudgeContext, documenting.target);
				expect(
					rejudged && {
						id: rejudged.finding.id,
						inputFingerprint: rejudged.finding.inputFingerprint,
						acknowledgeability: acknowledgeabilityOf(documenting.projection, rejudged),
					},
					`${domain} ${finding.kind} ${finding.subjectKey}`,
				).toEqual({
					id: finding.id,
					inputFingerprint: finding.inputFingerprint,
					acknowledgeability: subject.acknowledgeability,
				});
			}
		}
		// What only a monitor reports is shown with the limits to act on: exactly these domains have any.
		expect(limitDomains).toEqual([...statutoryLimitDomains]);
		// Every subject judged above is presented, whichever way it is listed.
		const inbox = await loadStatutoryReviewInbox(db, {
			organizationId: org.id,
			now,
			read: { includeResolved: true },
		});
		expect(inbox.unpresentedDomains).toEqual([]);
		expect(inbox.items.map((item) => `${item.listed} ${item.id}`).sort()).toEqual(judged.sort());
		// Every review projection is exercised, not only one per domain.
		expect([...agreedKinds].sort()).toEqual(
			expect.arrayContaining([
				"minijob_monthly_cap",
				"short_term_berufsmaessigkeit_check",
				"on_call_short_notice",
				"on_call_outside_frame",
				"jarbschg_saturday_work",
				"jarbschg_minor_contractor",
				"muschg_evening_work",
				"muschg_sunday_holiday_work",
				"arbzg_free_sundays_annual",
				"arbzg_working_time_average",
			]),
		);
	});

	// The horizon cases below leave the working-time average out: its window is its own.
	describe("arbzg_working_time covers the current week and the seven before it", () => {
		async function nightWorker(org: OnCallOrganization, key: string) {
			const who = await fx.employee(org, key, { birthday: "1990-01-01" });
			await domains.onCall.regularTerms(org, who);
			await admin.query(
				`UPDATE employee_employment_history SET arbzg_night_worker = true WHERE employee_id = $1`,
				[who.employeeId],
			);
			return who;
		}
		const readAverage = (org: OnCallOrganization) =>
			loadStatutoryReviewInbox(db, {
				organizationId: org.id,
				now,
				read: { domains: ["arbzg_working_time"] },
			});
		const exceeded = async (who: FixtureEmployee, org: OnCallOrganization, monday: string) => {
			const [evaluation] = await evaluateArbzgWorkingTime(db, {
				organizationId: org.id,
				employeeIds: [who.employeeId],
				weeks: {
					from: monday,
					toExclusive: parsePlainDate(monday).add({ weeks: 1 }).toString(),
				},
			});
			return evaluation?.findings.map((finding) => finding.subjectKey);
		};

		// Ten-hour nights, Monday to Saturday, in the week and the three before it: only this week's
		// four-week window is exceeded (11,520 minutes). From today, Wednesday of W47, they are
		// published shifts: planned, not completed, so W47 has 20 of its 24 nights.
		it.each([
			{ monday: "2026-09-21", week: "2026-W39", listed: false, workedMinutes: 14_400 },
			{ monday: "2026-09-28", week: "2026-W40", listed: true, workedMinutes: 14_400 },
			{ monday: "2026-11-16", week: "2026-W47", listed: true, workedMinutes: 12_000 },
		])("$week is listed and counted: $listed", async ({ monday, week, listed, workedMinutes }) => {
			const key = `average-${week.toLowerCase()}`;
			const org = await domains.onCall.organization(key);
			const nights = await nightWorker(org, `${key}-nights`);
			const first = parsePlainDate(monday).subtract({ weeks: 3 }).toString();
			const last = parsePlainDate(monday).add({ days: 5 }).toString();
			for (const date of datesOf(first, last, [1, 2, 3, 4, 5, 6])) {
				const night = { date, startTime: "21:00", endTime: "07:00" };
				if (date < today.toString()) await domains.onCall.work(org, nights, night);
				else await domains.shift(org, { employeeId: nights.employeeId, ...night });
			}
			expect(await exceeded(nights, org, monday)).toEqual([week]);

			const inbox = await readAverage(org);

			expect(inbox.items.map((item) => [item.subjectKey, item.detail])).toEqual(
				listed
					? [
							[
								week,
								expect.objectContaining({
									type: "arbzg_working_time_average",
									target: { employeeId: nights.employeeId, weekStart: monday },
									average: expect.objectContaining({ workedMinutes }),
								}),
							],
						]
					: [],
			);
			expect(inbox.domains).toEqual([
				expect.objectContaining({ status: "loaded", critical: listed ? 1 : 0, warning: 0 }),
			]);
		});

		it("leaves next week out, though completed work already exceeds its window", async () => {
			const org = await domains.onCall.organization("average-next");
			const nights = await nightWorker(org, "average-next-nights");
			// Fourteen 14-hour nights from 2 November to yesterday: 11,760 minutes, in the windows of
			// W47 and W48 alike.
			for (const date of datesOf("2026-11-02", "2026-11-17", [1, 2, 3, 4, 5, 6])) {
				await domains.onCall.work(org, nights, { date, startTime: "18:00", endTime: "08:00" });
			}
			expect(await exceeded(nights, org, "2026-11-23")).toEqual(["2026-W48"]);

			const inbox = await readAverage(org);

			expect(inbox.items.map((item) => item.subjectKey)).toEqual(["2026-W47"]);
			expect(inbox.domains).toEqual([expect.objectContaining({ critical: 1, warning: 0 })]);
		});
	});

	describe("with maternity protection among the domains read", () => {
		/** Runs `run` while every statement `matches` fails, echoing what it bound as PostgreSQL may. */
		async function whileFailing<T>(matches: RegExp, run: () => Promise<T>): Promise<T> {
			const query = pool.query.bind(pool);
			let failed = 0;
			const spy = vi.spyOn(pool, "query").mockImplementation(((
				...args: Parameters<typeof query>
			) => {
				const [statement, values] = args as unknown as [
					string | { text: string; values?: unknown[] },
					unknown[]?,
				];
				const text = typeof statement === "string" ? statement : statement.text;
				if (!matches.test(text)) return query(...args);
				failed += 1;
				const bound = typeof statement === "string" ? values : (statement.values ?? values);
				return Promise.reject(
					Object.assign(new Error(`refused ${JSON.stringify(bound)}`), { code: "57014" }),
				);
			}) as typeof pool.query);
			try {
				return await run();
			} finally {
				spy.mockRestore();
				expect(failed).toBeGreaterThan(0);
			}
		}

		it.each([
			{ read: "maternity protection alone", selected: ["maternity_protection"] as const },
			{ read: "every domain", selected: statutoryReviewDomains },
		])("names no protected employee when a lookup fails, reading $read", async ({ selected }) => {
			const seed = await domains.seed("a");
			const organizationId = seed.org.id;
			const who = await fx.employee(seed.org, "a-protected");
			await fx.membership(seed.org, who, "member");
			await recordMaternityLimitsPeriod(db, {
				organizationId,
				employeeId: who.employeeId,
				actorUserId: seed.owner.userId,
				startsOn: "2026-11-01",
				endsOn: "2027-03-31",
			});
			const shiftId = await domains.shift(seed.org, {
				employeeId: who.employeeId,
				date: "2026-11-25",
				startTime: "19:00",
				endTime: "22:00",
			});
			const [evening] = await loadEveningReviews(db, { organizationId, now });
			// Stored directly: documenting it judges by the real clock, past the fixture's days.
			await recordStatutoryAcknowledgement(db, {
				organizationId,
				employeeId: who.employeeId,
				actorUserId: seed.owner.userId,
				kind: "maternity_evening_exception",
				findingKind: evening.kind,
				subjectKey: evening.subjectKey,
				inputFingerprint: evening.inputFingerprint,
				reason: "conditions_confirmed",
				metadata: { applicationReceivedOn: "2026-11-16" },
			});
			logged.length = 0;
			vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(...args));
			const load = () =>
				loadStatutoryReviewInbox(db, {
					organizationId,
					now,
					read: { domains: selected, includeResolved: true },
				});
			const statusOf = ({ domains: summaries }: Awaited<ReturnType<typeof load>>) =>
				summaries.find(({ domain }) => domain === "maternity_protection")?.status;

			// The page's employee names: the read fails.
			const failure = await whileFailing(/from "employee" inner join "user"/, () =>
				load().catch((error: unknown) => error),
			);
			expect(failure).toBeInstanceOf(MaternityProtectionFailure);
			expect(failure).toMatchObject({ code: "57014" });
			// Who acknowledged, in `present`: maternity protection is unpresented.
			const unpresented = await whileFailing(/"first_name".* from "user" where/, load);
			expect(unpresented.unpresentedDomains).toEqual(["maternity_protection"]);
			expect(statusOf(unpresented)).toBe("loaded");
			// Her protection, in `judge`: maternity protection is unavailable.
			const unjudged = await whileFailing(/from "employee_maternity_evening_ending"/, load);
			expect(statusOf(unjudged)).toBe("unavailable");

			const told = inspect([failure, ...logged], { depth: null, showHidden: true });
			expect(told).toContain("57014");
			for (const value of [who.employeeId, seed.owner.userId, shiftId, organizationId]) {
				expect(told).not.toContain(value);
			}
			expect(told).not.toMatch(/params|Failed query|refused/i);
		});
	});

	describe("covers the planning horizon", () => {
		const minijob = minijobFixture(admin, fx);
		let owner: FixtureEmployee | null = null;
		const shortTerm = shortTermFixture(admin, async () => {
			if (!owner) throw new Error("no owner yet");
			return owner;
		});

		/** Before today: recorded work; from today on: a published shift. */
		async function workOrShift(
			org: OnCallOrganization,
			who: FixtureEmployee,
			date: string,
			startTime: string,
			endTime: string,
		) {
			if (date < today.toString()) {
				await domains.onCall.work(org, who, { date, startTime, endTime });
			} else {
				await domains.shift(org, {
					employeeId: who.employeeId,
					date,
					startTime,
					endTime,
					publishedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
					assignmentChangedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
				});
			}
		}

		interface HorizonCase {
			/** The days whose subject holds the horizon's first and last day: listed and counted. */
			readonly inside: readonly string[];
			/** Days of the first subjects past the list's window (a widening of the horizon). */
			readonly outside: readonly string[];
			/** Sets up the employee; `place` then puts a finding on `day`, matched by the predicate. */
			setUp(org: OnCallOrganization, owner: FixtureEmployee): Promise<FixtureEmployee>;
			place(
				org: OnCallOrganization,
				who: FixtureEmployee,
				day: string,
			): Promise<(item: StatutoryReviewInboxItem) => boolean>;
		}

		const EIGHT_HOURS_AT_100_EUR = { from: "2026-01-01", hourlyRate: 100 };
		const monthOf = (day: string) => day.slice(0, 7);

		// Every `planning_horizon` review list has a case: a domain registered later fails here
		// until it gets one.
		const cases: Record<Exclude<StatutoryReviewDomain, "arbzg_working_time">, HorizonCase> = {
			// Months: the last 12 through every month the horizon touches.
			minijob: {
				inside: [FIRST_DAY, LAST_DAY],
				outside: ["2027-02-01"],
				async setUp(org, creator) {
					const who = await fx.employee(org, "mini", { contractType: "hourly" });
					await minijob.terms(who, creator, EIGHT_HOURS_AT_100_EUR);
					return who;
				},
				async place(org, who, day) {
					await workOrShift(org, who, day, "08:00", "16:00");
					return (item) => item.kind === "minijob_monthly_cap" && item.subjectKey === monthOf(day);
				},
			},
			// Months of the previous, the current and the next calendar year.
			short_term: {
				inside: [FIRST_DAY, LAST_DAY],
				outside: ["2028-01-03"],
				async setUp(_org, _creator) {
					const who = await fx.employee(_org, "seasonal", { contractType: "hourly" });
					await shortTerm.terms(who, EIGHT_HOURS_AT_100_EUR);
					return who;
				},
				async place(org, who, day) {
					await workOrShift(org, who, day, "08:00", "16:00");
					return (item) =>
						item.kind === "short_term_berufsmaessigkeit_check" && item.subjectKey === monthOf(day);
				},
			},
			// Compliance weeks: 26 back through the week of the horizon's last day.
			working_student: {
				inside: [FIRST_DAY, LAST_DAY],
				outside: ["2027-01-18"],
				async setUp(org, creator) {
					const who = await fx.employee(org, "student", { contractType: "hourly" });
					await admin.query(
						`INSERT INTO employee_employment_history (employee_id, organization_id, valid_from,
							valid_from_date, contract_type, hourly_rate, currency, employment_profile, review_state,
							created_by, updated_at)
						 VALUES ($1, $2, '2026-01-01', '2026-01-01', 'hourly', 14.00, 'EUR', 'working_student',
							'confirmed', $3, now())`,
						[who.employeeId, org.id, creator.userId],
					);
					return who;
				},
				async place(org, who, day) {
					const date = parsePlainDate(day);
					const monday = date.subtract({ days: date.dayOfWeek - 1 }).toString();
					const friday = parsePlainDate(monday).add({ days: 4 }).toString();
					// 27.5 hours of weekday daytime work in the lecture period.
					for (const weekday of datesOf(monday, friday, [1, 2, 3, 4, 5])) {
						await workOrShift(org, who, weekday, "08:00", "13:30");
					}
					return (item) => item.reviewDomain === "working_student" && item.periodStart === monday;
				},
			},
			// Days: 28 back (finished weeks under the band) to the horizon's end.
			on_call: {
				inside: [FIRST_DAY, LAST_DAY],
				outside: ["2027-01-14"],
				async setUp(org) {
					const who = await fx.employee(org, "caller", { contractType: "hourly" });
					// Mondays 08:00–12:00 only: an evening call is outside the frame.
					await domains.onCall.onCallTerms(org, who, {
						kind: "unspecified",
						from: "2026-11-01",
						frame: [{ weekday: 1, startMinute: 8 * 60, endMinute: 12 * 60 }],
					});
					return who;
				},
				async place(org, who, day) {
					const shiftId = await domains.shift(org, {
						employeeId: who.employeeId,
						date: day,
						startTime: "18:00",
						endTime: "22:00",
						publishedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
						assignmentChangedAt: Temporal.Instant.from("2026-11-02T09:00:00Z"),
					});
					return (item) =>
						item.kind === "on_call_outside_frame" && item.subjectKey === `shift:${shiftId}`;
				},
			},
			// Days: exactly the horizon.
			youth_apprentice: {
				inside: [FIRST_DAY, LAST_DAY],
				outside: ["2026-11-10", "2027-01-14"],
				setUp: (org) => fx.employee(org, "minor", { birthday: "2010-05-01" }),
				async place(org, who, day) {
					// Night work of a 16-year-old.
					await workOrShift(org, who, day, "20:30", "22:30");
					return (item) => item.reviewDomain === "youth_apprentice" && item.periodStart === day;
				},
			},
			// Days: exactly the horizon.
			maternity_protection: {
				inside: [FIRST_DAY, LAST_DAY],
				outside: ["2026-11-10", "2027-01-14"],
				async setUp(org, creator) {
					const who = await fx.employee(org, "protected");
					await recordMaternityWorkBan(db, {
						organizationId: org.id,
						employeeId: who.employeeId,
						actorUserId: creator.userId,
						banKind: "mandatory",
						startsOn: "2026-11-01",
						endsOn: "2027-03-31",
					});
					return who;
				},
				async place(org, who, day) {
					const shiftId = await domains.shift(org, {
						employeeId: who.employeeId,
						date: day,
						startTime: "08:00",
						endTime: "12:00",
					});
					return (item) =>
						item.kind === "muschg_work_ban" && item.subjectKey === `shift:${shiftId}`;
				},
			},
			// Sundays: the horizon's first and last Sunday. A missing replacement day is judged while its
			// window (two weeks either side of the Sunday) touches the horizon: outside are the first
			// Sundays whose window does not.
			sunday_holiday_rest: {
				inside: ["2026-11-15", "2027-01-10"],
				outside: ["2026-10-25", "2027-01-31"],
				setUp: (org) => fx.employee(org, "sundays"),
				async place(org, who, sunday) {
					// Work on the Sunday and every Werktag of its replacement window (the two weeks
					// before and after it): no day replaces it. No other Sunday is worked.
					const date = parsePlainDate(sunday);
					const window = datesOf(
						date.subtract({ days: 13 }).toString(),
						date.add({ days: 13 }).toString(),
						[1, 2, 3, 4, 5, 6],
					);
					for (const day of [sunday, ...window]) {
						await workOrShift(org, who, day, "10:00", "14:00");
					}
					return (item) =>
						item.kind === "arbzg_sunday_replacement_missing" && item.periodStart === sunday;
				},
			},
		};

		it("has a case for every planning-horizon review list", () => {
			expect(
				statutoryReviewDomains.filter(
					(domain) => statutoryReviewLists[domain].coverage === "planning_horizon",
				),
			).toEqual(Object.keys(cases));
			expect([FIRST_DAY, LAST_DAY]).toEqual(["2026-11-11", "2027-01-13"]);
		});

		for (const [domain, horizonCase] of Object.entries(cases) as [
			keyof typeof cases,
			HorizonCase,
		][]) {
			const days = [
				...horizonCase.inside.map((day) => ({ day, listed: true })),
				...horizonCase.outside.map((day) => ({ day, listed: false })),
			];
			it.each(days)(
				`${domain}: a finding on $day is listed and counted: $listed`,
				async ({ day, listed }) => {
					const key = `${domain.replaceAll("_", "-")}-${day}`;
					const org = await domains.onCall.organization(key);
					owner = await fx.employee(org, `${key}-owner`, { role: "admin" });
					await fx.membership(org, owner, "owner");
					const who = await horizonCase.setUp(org, owner);
					const counts = async () =>
						(
							await loadStatutoryReviewInbox(db, { organizationId: org.id, now, read: "counts" })
						).domains.find((summary) => summary.domain === domain);
					const open = (summary: Awaited<ReturnType<typeof counts>>) =>
						(summary?.critical ?? 0) + (summary?.warning ?? 0);
					const before = await counts();

					const isPlaced = await horizonCase.place(org, who, day);

					const { items } = await loadStatutoryReviewInbox(db, {
						organizationId: org.id,
						now,
						read: { domains: [domain], includeResolved: true },
					});
					const after = await counts();
					expect(after?.status).toBe("loaded");
					if (listed) {
						expect(items.filter(isPlaced)).toHaveLength(1);
						expect(open(after)).toBeGreaterThan(open(before));
					} else {
						expect(items.filter(isPlaced)).toEqual([]);
						expect(after).toEqual(before);
					}
				},
			);
		}
	});
});
