/**
 * The monitor over a long history (#2126): every day is read once and every worked day judged once, however
 * far its rest is followed, with the same findings whatever days are judged or covered.
 */
import { Temporal } from "temporal-polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { epochDayOf, type SundayRestPlannedShift, type SundayRestWork } from "./days";
import type { loadSundayRestFacts } from "./facts";
import { judgeSundayRestFindings } from "./monitor";
import type { restAllocations } from "./rest-allocation";

const ADJACENCY = "arbzg_replacement_rest_adjacency";
const EPOCH = parsePlainDate("1970-01-01");
const dateOf = (epochDay: number) => EPOCH.add({ days: epochDay });
const day = (date: string) => epochDayOf(parsePlainDate(date));
const instant = (epochDay: number, hour: number) =>
	Temporal.Instant.fromEpochMilliseconds((epochDay * 24 + hour) * 3_600_000);

interface Roster {
	/** Worked hours by day. */
	readonly slots: ReadonlyMap<number, readonly [from: number, until: number]>;
	readonly today: number;
}

const state = vi.hoisted(() => ({
	roster: null as unknown,
	/** The days each read of work covers. */
	reads: [] as Pick<
		Parameters<typeof loadSundayRestFacts>[1],
		"from" | "until" | "contractDates" | "holidaysFrom" | "holidaysUntil"
	>[],
	/** How often the rest of a worked day was worked out. */
	judged: 0,
	turns: 0,
}));
const roster = () => state.roster as Roster;

const records = ({ slots, today }: Roster) =>
	[...slots].flatMap(([on, [from, until]]) =>
		on < today
			? [
					{
						on,
						id: `work-${on}`,
						start: instant(on, from),
						end: instant(on, until),
						clockInOffsetMinutes: 0,
						clockOutOffsetMinutes: 0,
					},
				]
			: [],
	);
const shifts = ({ slots, today }: Roster) =>
	[...slots].flatMap(([on, [from, until]]) =>
		on >= today
			? [{ on, id: `shift-${on}`, start: instant(on, from), end: instant(on, until) }]
			: [],
	);

vi.mock("../thresholds", () => ({
	loadStatutoryThresholds: async () => {
		const values: Record<string, number> = {
			de_arbzg_min_free_sundays_per_year: 15,
			de_arbzg_sunday_replacement_window_days: 14,
			de_arbzg_holiday_replacement_window_days: 56,
			de_arbzg_min_daily_rest_minutes: 660,
		};
		return {
			rows: (key: string) => [{ value: values[key] }],
			valueOn: (key: string) => values[key] ?? null,
		};
	},
}));
vi.mock("@/lib/work-policy/longest-holiday-window", () => ({
	loadLongestHolidayArrangementWindow: async () => 0,
}));
vi.mock("@/lib/work-policy/rest-period-lengths", () => ({
	loadRestPeriodLengths: async () => null,
}));
vi.mock("./rest-allocation", async (original) => {
	const actual = await original<{ restAllocations: typeof restAllocations }>();
	return {
		...actual,
		restAllocations: (input: Parameters<typeof restAllocations>[0]) => {
			const allocated = actual.restAllocations(input);
			return (index: number) => {
				const allocation = allocated(index);
				return {
					...allocation,
					judged: () => {
						state.judged += 1;
						return allocation.judged();
					},
				};
			};
		},
	};
});
vi.mock("node:timers/promises", async (original) => {
	const actual = await original<typeof import("node:timers/promises")>();
	return {
		...actual,
		setImmediate: () => {
			state.turns += 1;
			return actual.setImmediate();
		},
	};
});
vi.mock("./facts", async (original) => ({
	...(await original<typeof import("./facts")>()),
	loadFirstRecordedWorkDays: async () =>
		new Map([["worker", dateOf(Math.min(...roster().slots.keys()) - 2)]]),
	loadLastPlannedDays: async () =>
		new Map([["worker", dateOf(Math.max(...roster().slots.keys()))]]),
	// As the real one: work two days wider each side than `[from, until)`, shifts from the day before.
	loadSundayRestFacts: async (
		_db: unknown,
		{
			from,
			until,
			contractDates,
			holidaysFrom,
			holidaysUntil,
		}: Parameters<typeof loadSundayRestFacts>[1],
	) => {
		state.reads.push({ from, until, contractDates, holidaysFrom, holidaysUntil });
		const within = <T extends { on: number }>(all: readonly T[], early: number, late: number) =>
			all.filter(({ on }) => on >= day(from) - early && on < day(until) + late);
		const contract = {
			isEmployedOnDay: true,
			engagementKind: "employee",
			arbzgScope: "standard",
			workPolicy: null,
		};
		return {
			employeeIds: ["worker"],
			employeeTime: {
				stintsOf: () => ({ periods: [], employeeEngagementKind: "employee" }),
			},
			birthdays: new Map(),
			contracts: new Map([["worker", new Map(contractDates.map((date) => [date, contract]))]]),
			workByEmployee: new Map<string, SundayRestWork[]>([
				["worker", within(records(roster()), 2, 1)],
			]),
			shiftsByEmployee: new Map<string, SundayRestPlannedShift[]>([
				["worker", within(shifts(roster()), 1, 0)],
			]),
			publicHolidaysByEmployee: new Map([["worker", new Set()]]),
			absenceDaysByEmployee: new Map([["worker", new Set()]]),
		};
	},
}));

async function judge(window: readonly [from: number, until: number], covered: number) {
	const { today } = roster();
	const judged = await judgeSundayRestFindings({} as never, {
		organizationId: "organization",
		timezone: "UTC",
		window: { start: dateOf(window[0]).toString(), endExclusive: dateOf(window[1]).toString() },
		employeeIds: ["worker"],
		shiftStatuses: ["published"],
		coveredFuture: {
			start: dateOf(today - 7).toString(),
			endExclusive: dateOf(covered).toString(),
		},
		now: instant(today, 6),
	});
	return judged.map(({ finding }) => finding).filter(({ kind }) => kind === ADJACENCY);
}

function randomOf(seed: number) {
	let current = seed | 0;
	return () => {
		current = (current + 0x6d2b79f5) | 0;
		let mixed = Math.imul(current ^ (current >>> 15), 1 | current);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
	};
}

const FULL = [10, 20] as const;
const EARLY = [8, 12] as const;

/** Every Sunday worked, one free Werktag a week, half of them after a short day. */
function tight(from: string, until: string, today: string): Roster {
	const slots = new Map<number, readonly [number, number]>();
	const random = randomOf(7);
	for (let monday = day(from); monday < day(until); monday += 7) {
		const free = Math.floor(random() * 6);
		const early = random() < 0.5;
		for (let offset = 0; offset < 7; offset += 1) {
			if (offset === free) continue;
			slots.set(monday + offset, early && offset === free - 1 ? EARLY : FULL);
		}
	}
	return { slots, today: day(today) };
}

describe("Sunday rest over a long history (#2126)", () => {
	beforeEach(() => {
		state.reads = [];
		state.judged = 0;
		state.turns = 0;
	});

	it.each([
		["23 months", "2025-01-06", 2],
		["six years", "2021-01-04", 3],
	])(
		"reads every day of work once and judges it once when final: %s",
		async (_name, from, reads) => {
			state.roster = tight(from, "2027-03-29", "2026-11-30");
			const today = roster().today;
			const findings = await judge([today - 120, today + 14], today + 60);
			expect(findings.length).toBeGreaterThan(5);
			// First what usually decides it, then days before and after those.
			const inOrder = [...state.reads].sort((a, b) => (a.from < b.from ? -1 : 1));
			for (const [index, read] of inOrder.entries()) {
				const next = inOrder[index + 1];
				if (next) expect(read.until <= next.from).toBe(true);
			}
			const [first] = inOrder;
			expect(first && first.from < from).toBe(true);
			expect(state.reads.filter((read) => read.from <= "2026-01-01")).toHaveLength(reads);
			// 19 Sundays of which a window reaches the days judged, not once more per read.
			expect(state.judged).toBeLessThanOrEqual(22);
		},
	);

	// The days judged end on each weekday once: a gap of two days only hides some of the Sundays.
	it.each([0, 1, 2, 3, 4, 5, 6])(
		"reads every Sunday's contract and every public holiday between its reads, %i days on",
		async (on) => {
			state.roster = tight("2025-01-06", "2027-12-27", "2026-11-30");
			const today = roster().today;
			await judge([today - 14, today + 14 + on], today + 14);
			const inOrder = [...state.reads].sort((a, b) => (a.from < b.from ? -1 : 1));
			// Some of it is read ahead, after the days read first.
			expect(state.reads.slice(1).some((read) => read.from > (state.reads[0]?.from ?? ""))).toBe(
				true,
			);
			for (const [index, read] of inOrder.entries()) {
				const next = inOrder[index + 1];
				if (!next) continue;
				expect(read.until).toBe(next.from);
				expect(read.holidaysUntil).toBe(next.holidaysFrom);
			}
			const sundays = inOrder.flatMap((read) => read.contractDates).sort();
			for (const [index, sunday] of sundays.entries()) {
				const next = sundays[index + 1];
				if (next) expect(day(next) - day(sunday)).toBe(7);
			}
		},
	);

	it("gives other work of the process its turn while it judges one employee", async () => {
		state.roster = tight("2025-01-06", "2027-03-29", "2026-11-30");
		let now = 0;
		const clock = vi.spyOn(performance, "now").mockImplementation(() => {
			now += 60;
			return now;
		});
		const today = roster().today;
		await judge([today - 120, today + 14], today + 60);
		clock.mockRestore();
		expect(state.turns).toBeGreaterThanOrEqual(19);
	});

	it("finds the same for a worked day whatever days are judged, and definite ones whatever is covered", async () => {
		const counts = { same: 0, definite: 0, further: 0 };
		for (let seed = 1; seed <= 25; seed += 1) {
			const random = randomOf(seed);
			const today = day("2027-02-01") + Math.floor(random() * 20);
			const slots = new Map<number, readonly [number, number]>();
			const [free, early, sundays] = [0.1 + random() * 0.15, random() * 0.5, 0.5 + random() / 2];
			const until = today + 21 + Math.floor(random() * 40);
			for (let on = today - 60 - Math.floor(random() * 500); on < until; on += 1) {
				const chance = dateOf(on).dayOfWeek === 7 ? 1 - sundays : free;
				if (random() >= chance) slots.set(on, random() < early ? EARLY : FULL);
			}
			state.roster = { slots, today } satisfies Roster;
			const covered = today + 7 + Math.floor(random() * 14);
			const [wide, ...narrow] = [
				await judge([today - 40, today + 21], covered),
				await judge([today, today + 7], covered),
				await judge([today - 14, today - 7], covered),
				await judge([today + 7, today + 21], covered),
			];
			const known = new Map(wide?.map((finding) => [finding.subjectKey, finding]));
			for (const finding of narrow.flat()) {
				const other = known.get(finding.subjectKey);
				if (!other) continue;
				expect(finding, `seed ${seed}`).toEqual(other);
				counts.same += 1;
			}
			const later = await judge([today - 40, today + 21], covered + 1 + Math.floor(random() * 14));
			for (const finding of later) {
				const other = known.get(finding.subjectKey);
				if (!other || other.provisional) continue;
				expect(finding.inputFingerprint, `seed ${seed}, ${finding.subjectKey}`).toBe(
					other.inputFingerprint,
				);
				counts.definite += 1;
			}
			counts.further += state.reads.length;
		}
		expect(counts.same).toBeGreaterThan(20);
		expect(counts.definite).toBeGreaterThan(20);
		// More than one read each for the five judgements of a roster: some are followed further.
		expect(counts.further).toBeGreaterThan(25 * 5);
	});
});
