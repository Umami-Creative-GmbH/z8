/**
 * #1994, #2225: one inbox read evaluates each monitor once (real PostgreSQL). The Command Center
 * reloads the counts every two minutes, so every review list judges once per read through one
 * request-scoped reader, and counts read no names. The memoized reader dedups SQL, not evaluation:
 * the evaluator spies below are the only proof that each monitor is evaluated once per read.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, pool } from "@/db";
import { integrationAdminPool } from "@/test/integration-database";
import { statutoryFixture } from "@/test/statutory-fixtures";
import {
	STATUTORY_DOMAINS_NOW as now,
	statutoryDomainsFixture,
} from "./__tests__/statutory-domains-fixture";
import { apprenticeReleaseScheduleContributor } from "./apprenticeship/release-conflict-contributor";
import { evaluateArbzgWorkingTime } from "./arbzg-working-time/monitor";
import { listEveningExceptions } from "./maternity/evening-exception-review";
import { maternityScheduleContributor } from "./maternity/maternity-contributor";
import { listSundayHolidayExceptions } from "./maternity/sunday-holiday-exception-review";
import { evaluateMinijobEarnings } from "./minijob/evaluate-minijob";
import { loadMinijobExceedanceReviews } from "./minijob/minijob-reviews";
import { evaluateOnCallFindings } from "./on-call/monitor";
import { type StatutoryReviewDomain, statutoryReviewPageDomains } from "./review-domains";
import { loadStatutoryReviewInbox } from "./review-inbox";
import { evaluateShortTermEmployment } from "./short-term/evaluate";
import { listShortTermBerufsmaessigkeitReviews } from "./short-term/monitor";
import { evaluateJudgedSundayRestFindings } from "./sunday-rest/monitor";
import { evaluateWorkingStudents } from "./working-student/monitor";
import { jarbschgScheduleContributor } from "./youth/jarbschg-contributor";
import { evaluateMinorContractorReviewFindings } from "./youth/minor-contractor-review";
import { youthSeed } from "./youth/testing/youth-seed";

vi.mock("./minijob/evaluate-minijob", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./minijob/evaluate-minijob")>();
	return { ...actual, evaluateMinijobEarnings: vi.fn(actual.evaluateMinijobEarnings) };
});
vi.mock("./short-term/evaluate", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./short-term/evaluate")>();
	return { ...actual, evaluateShortTermEmployment: vi.fn(actual.evaluateShortTermEmployment) };
});
vi.mock("./working-student/monitor", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./working-student/monitor")>();
	return { ...actual, evaluateWorkingStudents: vi.fn(actual.evaluateWorkingStudents) };
});
vi.mock("./on-call/monitor", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./on-call/monitor")>();
	return { ...actual, evaluateOnCallFindings: vi.fn(actual.evaluateOnCallFindings) };
});
vi.mock("./youth/minor-contractor-review", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./youth/minor-contractor-review")>();
	return {
		...actual,
		evaluateMinorContractorReviewFindings: vi.fn(actual.evaluateMinorContractorReviewFindings),
	};
});
vi.mock("./sunday-rest/monitor", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./sunday-rest/monitor")>();
	return {
		...actual,
		evaluateJudgedSundayRestFindings: vi.fn(actual.evaluateJudgedSundayRestFindings),
	};
});
vi.mock("./arbzg-working-time/monitor", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./arbzg-working-time/monitor")>();
	return { ...actual, evaluateArbzgWorkingTime: vi.fn(actual.evaluateArbzgWorkingTime) };
});

/** The monitor evaluations each review list judges by, per review domain. */
const evaluators: Record<StatutoryReviewDomain, readonly (() => number)[]> = {
	minijob: [() => vi.mocked(evaluateMinijobEarnings).mock.calls.length],
	short_term: [() => vi.mocked(evaluateShortTermEmployment).mock.calls.length],
	working_student: [() => vi.mocked(evaluateWorkingStudents).mock.calls.length],
	on_call: [() => vi.mocked(evaluateOnCallFindings).mock.calls.length],
	youth_apprentice: [
		() => vi.mocked(jarbschgScheduleContributor.evaluate).mock.calls.length,
		() => vi.mocked(apprenticeReleaseScheduleContributor.evaluate).mock.calls.length,
		() => vi.mocked(evaluateMinorContractorReviewFindings).mock.calls.length,
	],
	maternity_protection: [() => vi.mocked(maternityScheduleContributor.evaluate).mock.calls.length],
	sunday_holiday_rest: [() => vi.mocked(evaluateJudgedSundayRestFindings).mock.calls.length],
	arbzg_working_time: [() => vi.mocked(evaluateArbzgWorkingTime).mock.calls.length],
};

/** How often each domain's monitors were evaluated: one count per evaluator. */
const evaluations = () =>
	Object.fromEntries(
		Object.entries(evaluators).map(([domain, counts]) => [domain, counts.map((count) => count())]),
	);

/** Every evaluator evaluated exactly once. */
const once = Object.fromEntries(
	Object.entries(evaluators).map(([domain, counts]) => [domain, counts.map(() => 1)]),
);

const timezone = "Europe/Berlin";

/** Every statement the app pool runs while `run` runs, as SQL text with its parameters. */
async function statementsOf<T>(
	run: () => Promise<T>,
): Promise<{ result: T; statements: string[] }> {
	const statements: string[] = [];
	const query = pool.query.bind(pool);
	const spy = vi.spyOn(pool, "query").mockImplementation(((...args: Parameters<typeof query>) => {
		const [text, values] = args as unknown as [
			string | { text: string; values?: unknown[] },
			unknown[]?,
		];
		statements.push(
			typeof text === "string"
				? JSON.stringify([text, values ?? []])
				: JSON.stringify([text.text, text.values ?? values ?? []]),
		);
		return query(...args);
	}) as typeof pool.query);
	try {
		return { result: await run(), statements };
	} finally {
		spy.mockRestore();
	}
}

/** The SQL text of each statement (`statementsOf` keeps them JSON-encoded with their parameters). */
const sqlTexts = (statements: readonly string[]) =>
	statements.map((statement) => (JSON.parse(statement) as [string, unknown[]])[0]);

describe("statutory review inbox loads (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t1994-loads");
	const domains = statutoryDomainsFixture(admin, fx);

	beforeEach(async () => {
		await fx.cleanup();
		domains.reset();
		vi.restoreAllMocks();
		vi.clearAllMocks();
		for (const contributor of [
			jarbschgScheduleContributor,
			apprenticeReleaseScheduleContributor,
			maternityScheduleContributor,
		]) {
			vi.spyOn(contributor, "evaluate");
		}
	});
	afterAll(fx.cleanup);

	it("evaluates every review list's monitor once per counts read", async () => {
		const seed = await domains.seed("a");

		await loadStatutoryReviewInbox(db, { organizationId: seed.org.id, now, read: "counts" });

		// Short-term too: its review years cover the horizon, so its allowance findings come from
		// the same evaluation as its Berufsmäßigkeit prompts.
		expect(evaluations()).toEqual(once);
	});

	it("evaluates every review list's monitor once and runs no read twice per items read", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;

		const { result: inbox, statements } = await statementsOf(() =>
			loadStatutoryReviewInbox(db, { organizationId, now, read: { includeResolved: true } }),
		);

		expect(evaluations()).toEqual(once);
		const repeated = statements.filter(
			(statement, index) => statements.indexOf(statement) !== index,
		);
		expect(repeated).toEqual([]);

		// The same items the domains' own review lists show.
		const minijob = await loadMinijobExceedanceReviews(db, {
			organizationId,
			now,
			includeAcknowledged: true,
		});
		expect(
			inbox.items
				.filter((item) => item.listed === "review" && item.reviewDomain === "minijob")
				.map((item) => [item.id, item.employeeName, item.severity, item.acknowledgementStatus]),
		).toEqual(
			minijob.map((review) => [
				review.id,
				review.employeeName,
				review.severity,
				review.acknowledgement.status,
			]),
		);
	});

	it("evaluates no monitor more often per page load than before its sections moved", async () => {
		const seed = await domains.seed("a");
		const input = { organizationId: seed.org.id, now };

		// Reviews & Conflicts: the page read, and the lists its other sections of these domains load.
		await loadStatutoryReviewInbox(db, { ...input, read: { domains: statutoryReviewPageDomains } });
		await loadMinijobExceedanceReviews(db, input);
		await listShortTermBerufsmaessigkeitReviews(db, { ...input, timezone });
		await listEveningExceptions(db, { ...input, timezone });
		await listSundayHolidayExceptions(db, { ...input, timezone });

		expect(evaluations()).toMatchObject({
			// 2 until #2230, then 1.
			minijob: [2],
			short_term: [2],
			// 3 until #2228, then 1.
			maternity_protection: [3],
			// Every section moved: JArbSchG, apprentice release and minor contractors once each.
			youth_apprentice: [1, 1, 1],
		});
	});

	it("reads minors' birthdays and engagement periods once, with minor contractors on the roster (#2022)", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;
		const youth = youthSeed(admin);
		const contractors: string[] = [];
		for (const name of ["a-tutor", "a-helper"]) {
			const contractor = await fx.employee(seed.org, name, { birthday: "2011-05-01" });
			contractors.push(contractor.employeeId);
			await youth.engagement(seed.org, contractor, {
				kind: "contractor",
				from: "2026-09-01",
				until: null,
			});
		}

		const { result: inbox, statements } = await statementsOf(() =>
			loadStatutoryReviewInbox(db, { organizationId, now, read: { includeResolved: true } }),
		);

		expect(inbox.items.filter((item) => item.kind === "jarbschg_minor_contractor")).toHaveLength(2);
		expect(
			statements.filter((statement, index) => statements.indexOf(statement) !== index),
		).toEqual([]);
		// The minor contractor list reuses what the youth protection monitor read: one read each of
		// the minors' birthdays, engagement kinds and engagement periods.
		const reads = (contractorId: string, what: string) =>
			statements.filter((statement) => {
				const [text, params] = JSON.parse(statement) as [string, unknown[]];
				return text.includes(what) && params.includes(contractorId);
			});
		for (const contractorId of contractors) {
			expect(reads(contractorId, '"birthday"')).toHaveLength(1);
			expect(reads(contractorId, '"engagement_kind" from "employee"')).toHaveLength(1);
			expect(reads(contractorId, 'from "employee_employment_period"')).toHaveLength(1);
		}
	});

	it("counts without reading any employee's name, and lists nothing", async () => {
		const seed = await domains.seed("a");
		const organizationId = seed.org.id;

		const { result: counts, statements } = await statementsOf(() =>
			loadStatutoryReviewInbox(db, { organizationId, now, read: "counts" }),
		);

		expect(counts.domains.map((summary) => summary.status)).toEqual(
			counts.domains.map(() => "loaded"),
		);
		expect(counts.items).toEqual([]);
		expect(counts.notices).toEqual([]);
		// Names come from the user's first and last name: no statement reads them.
		expect(sqlTexts(statements).filter((text) => text.includes('"first_name"'))).toEqual([]);
	});
});
