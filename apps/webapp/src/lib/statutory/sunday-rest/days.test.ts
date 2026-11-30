import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { type Instant, parsePlainDate } from "@/lib/datetime/temporal-core";
import { sundaysOfYear } from "./annual";
import {
	epochDayOf,
	type SundayRestPlannedShift,
	type SundayRestWork,
	sundayRestDays,
} from "./days";

const ZONE = "Europe/Berlin";

/** An instant from a local wall time with an explicit UTC offset, e.g. `+01:00`. */
const atOffset = (date: string, time: string, offset: string): Instant =>
	Temporal.Instant.from(`${date}T${time}${offset}`);
const at = (date: string, time: string): Instant =>
	Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(ZONE).toInstant();

function work(
	start: Instant,
	end: Instant | null,
	offsets: { readonly in: number; readonly out?: number | null } = { in: 60, out: 60 },
): SundayRestWork {
	return {
		start,
		end,
		clockInOffsetMinutes: offsets.in,
		clockOutOffsetMinutes: end === null ? null : (offsets.out ?? offsets.in),
	};
}

function shift(id: string, date: string, start: string, end: string): SundayRestPlannedShift {
	const startAt = at(date, start);
	let endAt = at(date, end);
	if (Temporal.Instant.compare(endAt, startAt) <= 0) {
		endAt = at(parsePlainDate(date).add({ days: 1 }).toString(), end);
	}
	return { id, start: startAt, end: endAt };
}

/**
 * `records` with every read of a start or end counted: how often the judgement looks at the work
 * and plans it was given, a measure no machine's load can change.
 */
function counted<T extends { readonly start: Instant; readonly end: Instant | null }>(
	records: readonly T[],
	reads: { count: number },
): T[] {
	return records.map((record) => ({
		...record,
		get start() {
			reads.count += 1;
			return record.start;
		},
		get end() {
			reads.count += 1;
			return record.end;
		},
	}));
}

const day = parsePlainDate;
const NOW = at("2026-02-11", "12:00"); // a Wednesday
const NO_COVER = { start: "2026-02-11", endExclusive: "2026-02-11" };

describe("epochDayOf", () => {
	it("counts the days since 1970-01-01, leap days and centuries included", () => {
		expect(epochDayOf(day("1970-01-01"))).toBe(0);
		expect(epochDayOf(day("2000-02-29"))).toBe(11_016);
		for (const start of ["0000-01-01", "1899-12-01", "1969-12-01", "1999-12-01", "2099-12-01"]) {
			let on = day(start);
			const first = day("1970-01-01").until(on, { largestUnit: "days" }).days;
			for (let offset = 0; offset < 1500; offset += 1, on = on.add({ days: 1 })) {
				expect(epochDayOf(on)).toBe(first + offset);
			}
		}
	});
});

describe("sundayRestDays", () => {
	it("judges a past day without recorded work free, and one with recorded work worked", () => {
		const days = sundayRestDays({
			work: [work(at("2026-02-01", "09:00"), at("2026-02-01", "13:00"))],
			shifts: [],
			now: NOW,
			timezone: ZONE,
			coveredFuture: NO_COVER,
		});
		expect(days.statusOn(day("2026-02-01"))).toBe("worked");
		expect(days.statusOn(day("2026-02-08"))).toBe("free");
	});

	it("does not count a past planned shift that nobody worked", () => {
		const days = sundayRestDays({
			work: [],
			shifts: [shift("s1", "2026-02-08", "09:00", "17:00")],
			now: NOW,
			timezone: ZONE,
			coveredFuture: NO_COVER,
		});
		expect(days.statusOn(day("2026-02-08"))).toBe("free");
	});

	it("counts the Sunday part of overnight work by its event-local offsets", () => {
		const days = sundayRestDays({
			work: [
				// Saturday 22:00 to Sunday 02:00 local (+01:00): two hours on Sunday.
				work(atOffset("2026-01-31", "22:00", "+01:00"), atOffset("2026-02-01", "02:00", "+01:00")),
				// Sunday 22:00 to Monday 00:00 exactly: ends at Monday's midnight, Monday untouched.
				work(atOffset("2026-02-08", "22:00", "+01:00"), atOffset("2026-02-09", "00:00", "+01:00")),
			],
			shifts: [],
			now: NOW,
			timezone: ZONE,
			coveredFuture: NO_COVER,
		});
		expect(days.statusOn(day("2026-01-31"))).toBe("worked");
		expect(days.statusOn(day("2026-02-01"))).toBe("worked");
		expect(days.statusOn(day("2026-02-08"))).toBe("worked");
		expect(days.statusOn(day("2026-02-09"))).toBe("free");
	});

	it("reads the day boundaries from the captured offsets, not the organization zone", () => {
		// Recorded abroad at +05:00: Saturday 20:00–23:30 local there is Saturday 16:00–19:30 in
		// Berlin, and Sunday 01:00–03:00 local is Saturday 21:00–23:00 in Berlin: still Sunday work.
		const days = sundayRestDays({
			work: [
				work(atOffset("2026-01-31", "20:00", "+05:00"), atOffset("2026-01-31", "23:30", "+05:00"), {
					in: 300,
				}),
				work(atOffset("2026-02-08", "01:00", "+05:00"), atOffset("2026-02-08", "03:00", "+05:00"), {
					in: 300,
				}),
			],
			shifts: [],
			now: NOW,
			timezone: ZONE,
			coveredFuture: NO_COVER,
		});
		expect(days.statusOn(day("2026-02-01"))).toBe("free");
		expect(days.statusOn(day("2026-02-08"))).toBe("worked");
		expect(days.statusOn(day("2026-02-07"))).toBe("free");
	});

	it("opens the day by the clock-in offset and closes it by the clock-out offset across a DST change", () => {
		// 2026-10-25: Berlin falls back from +02:00 to +01:00 at 03:00. Clock-in Saturday 23:00
		// (+02:00), clock-out Sunday 00:30 (+01:00): the Sunday opens at 00:00+02:00.
		const now = at("2026-11-04", "12:00");
		const days = sundayRestDays({
			work: [
				work(atOffset("2026-10-24", "23:00", "+02:00"), atOffset("2026-10-25", "00:30", "+01:00"), {
					in: 120,
					out: 60,
				}),
				// Spring forward 2026-03-29 (02:00 → 03:00): Saturday 23:30+01:00 to Sunday 03:30+02:00.
				work(atOffset("2026-03-28", "23:30", "+01:00"), atOffset("2026-03-29", "03:30", "+02:00"), {
					in: 60,
					out: 120,
				}),
			],
			shifts: [],
			now,
			timezone: ZONE,
			coveredFuture: { start: "2026-11-04", endExclusive: "2026-11-04" },
		});
		expect(days.statusOn(day("2026-10-25"))).toBe("worked");
		expect(days.statusOn(day("2026-03-29"))).toBe("worked");
		expect(days.statusOn(day("2026-03-22"))).toBe("free");
	});

	it("judges future days by planned work and leaves days beyond the roster unknown", () => {
		const days = sundayRestDays({
			work: [],
			shifts: [
				shift("s1", "2026-02-15", "08:00", "12:00"),
				// Saturday night shift into Sunday 2026-03-01, beyond the covered roster.
				shift("s2", "2026-02-28", "22:00", "06:00"),
			],
			now: NOW,
			timezone: ZONE,
			coveredFuture: { start: "2026-02-11", endExclusive: "2026-02-23" },
		});
		expect(days.statusOn(day("2026-02-15"))).toBe("worked");
		expect(days.statusOn(day("2026-02-22"))).toBe("free");
		expect(days.statusOn(day("2026-03-01"))).toBe("worked");
		expect(days.statusOn(day("2026-03-08"))).toBe("unknown");
	});

	it("counts a running clock-in and its shift once, until the shift ends", () => {
		// Clocked in Sunday 07:55 for the 08:00–16:00 shift; now is Sunday 09:00.
		const now = at("2026-02-15", "09:00");
		const days = sundayRestDays({
			work: [work(at("2026-02-15", "07:55"), null)],
			shifts: [shift("s1", "2026-02-15", "08:00", "16:00")],
			now,
			timezone: ZONE,
			coveredFuture: { start: "2026-02-15", endExclusive: "2026-02-15" },
		});
		expect(days.statusOn(day("2026-02-15"))).toBe("worked");
		// Nothing planned or worked on Monday, beyond the roster.
		expect(days.statusOn(day("2026-02-16"))).toBe("unknown");
	});

	it("does not let work belonging to a shift that has not ended count the shift twice", () => {
		// The Sunday shift was worked early (Saturday 22:00 – Sunday 00:00 instead of Sunday). Its
		// remainder still counts as planned only while the shift has not ended.
		const now = at("2026-02-14", "23:30");
		const days = sundayRestDays({
			work: [work(at("2026-02-14", "22:00"), at("2026-02-14", "23:00"))],
			shifts: [shift("s1", "2026-02-14", "22:30", "01:00")],
			now,
			timezone: ZONE,
			coveredFuture: { start: "2026-02-14", endExclusive: "2026-02-28" },
		});
		// The shift's remainder (23:30–01:00) still reaches Sunday.
		expect(days.statusOn(day("2026-02-15"))).toBe("worked");
		expect(days.statusOn(day("2026-02-14"))).toBe("worked");
	});
	it("does not count a clock-in with no elapsed time as a worked day", () => {
		// Clocked in Sunday 12:00 without a matching shift, judged at that very instant.
		const now = at("2026-02-15", "12:00");
		const days = sundayRestDays({
			work: [work(now, null)],
			shifts: [],
			now,
			timezone: ZONE,
			coveredFuture: { start: "2026-02-15", endExclusive: "2026-02-22" },
		});
		expect(days.statusOn(day("2026-02-15"))).toBe("free");
	});

	it("keeps the rest of a running shift in the shift calendar, not the clock-in's offset", () => {
		// Berlin summer (+02:00): the shift runs Saturday 23:00 to Sunday 01:00. The clock-in at
		// Saturday 22:55 carries offset 0 (Saturday 20:55 there). At Saturday 23:30 Berlin, the
		// shift's remaining half hour on the Berlin Sunday is still planned work.
		const now = at("2026-06-13", "23:30");
		const days = sundayRestDays({
			work: [work(at("2026-06-13", "22:55"), null, { in: 0 })],
			shifts: [shift("s1", "2026-06-13", "23:00", "01:00")],
			now,
			timezone: ZONE,
			coveredFuture: { start: "2026-06-13", endExclusive: "2026-06-20" },
		});
		expect(days.statusOn(day("2026-06-13"))).toBe("worked");
		expect(days.statusOn(day("2026-06-14"))).toBe("worked");
	});

	it("reads an employee-year of about 500 work periods once, not once per judged day", () => {
		// Two periods every weekday and Saturday of 2026 up to `now`, plus ten Sundays, each day on
		// its own shift; the year's remaining Sundays planned. Each interval's days are worked out
		// once: judging every Sunday of the year looks at no interval again (it took over a second
		// when each day looked at all of them).
		const now = at("2026-11-18", "11:00");
		const periods: SundayRestWork[] = [];
		const shifts: SundayRestPlannedShift[] = [];
		let sundaysWorked = 0;
		for (let date = day("2026-01-01"); date.year === 2026; date = date.add({ days: 1 })) {
			const iso = date.toString();
			if (Temporal.Instant.compare(at(iso, "18:00"), now) > 0) {
				if (date.dayOfWeek === 7) shifts.push(shift(`s-${iso}`, iso, "08:00", "12:00"));
				continue;
			}
			if (date.dayOfWeek === 7 && sundaysWorked >= 10) continue;
			if (date.dayOfWeek === 7) sundaysWorked += 1;
			shifts.push(shift(`s-${iso}`, iso, "08:00", "17:30"));
			periods.push(work(at(iso, "08:00"), at(iso, "12:00")));
			periods.push(work(at(iso, "13:00"), at(iso, "17:30")));
		}
		expect(periods.length).toBeGreaterThan(500);

		const reads = { count: 0 };
		const days = sundayRestDays({
			work: counted(periods, reads),
			shifts: counted(shifts, reads),
			now,
			timezone: ZONE,
			coveredFuture: { start: "2026-11-18", endExclusive: "2027-01-01" },
		});
		const readsToPrepare = reads.count;
		const statuses = sundaysOfYear(2026).map((sunday) => days.statusOn(sunday));

		expect(statuses.filter((status) => status === "worked")).toHaveLength(16);
		expect(statuses.filter((status) => status === "free")).toHaveLength(36);
		expect(readsToPrepare).toBeGreaterThan(0);
		expect(reads.count).toBe(readsToPrepare);
	});

	it("matches two years of work to a roster with a shift every day without trying every shift", () => {
		// Through 31 March the review inbox judges the previous year too: a shift on every day of
		// 2026 and 2027, two periods recorded on each day up to `now`. Matching work to its shift
		// must not grow with work × shifts.
		const now = at("2027-02-18", "11:00");
		const periods: SundayRestWork[] = [];
		const shifts: SundayRestPlannedShift[] = [];
		for (let date = day("2026-01-01"); date.year <= 2027; date = date.add({ days: 1 })) {
			const iso = date.toString();
			shifts.push(shift(`s-${iso}`, iso, "08:00", "17:30"));
			if (Temporal.Instant.compare(at(iso, "18:00"), now) > 0) continue;
			periods.push(work(at(iso, "08:00"), at(iso, "12:00")));
			periods.push(work(at(iso, "13:00"), at(iso, "17:30")));
		}
		const sundays = [...sundaysOfYear(2026), ...sundaysOfYear(2027)];
		const reads = { count: 0 };
		const days = sundayRestDays({
			work: counted(periods, reads),
			shifts: counted(shifts, reads),
			now,
			timezone: ZONE,
			coveredFuture: { start: "2027-02-18", endExclusive: "2028-01-01" },
		});
		expect(sundays.every((sunday) => days.statusOn(sunday) === "worked")).toBe(true);
		// A handful of reads per period and shift; trying every shift for every period takes a
		// thousand times as many.
		expect(periods.length * shifts.length).toBeGreaterThan(500_000);
		expect(reads.count).toBeLessThan(15 * (periods.length + shifts.length));
	});
});
