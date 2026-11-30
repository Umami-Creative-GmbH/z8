import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { type Instant, parsePlainDate } from "@/lib/datetime/temporal-core";
import { type RestSide, sundayRestDays } from "./days";

// #2126: the rest directly beside a day, from the actual ends and starts of work. Weekday calendar:
// 2026-02-10 is a Tuesday, NOW a Wednesday.
const ZONE = "Europe/Berlin";
const at = (local: string): Instant =>
	Temporal.PlainDateTime.from(local).toZonedDateTime(ZONE).toInstant();
const NOW = at("2026-02-11T12:00");
const ALL_PAST = { start: "2026-02-11", endExclusive: "2026-02-11" };

type Recorded = readonly [start: string, end: string | null, offset?: number, offsetOut?: number];

function restBeside(
	day: string,
	input: {
		readonly work?: readonly Recorded[];
		readonly shifts?: readonly (readonly [start: string, end: string])[];
		readonly now?: Instant;
		readonly covered?: { readonly start: string; readonly endExclusive: string };
	},
): { before: string; after: string } {
	const instant = (text: string) =>
		/(?:Z|[+-]\d\d:\d\d)$/.test(text) ? Temporal.Instant.from(text) : at(text);
	const { before, after } = sundayRestDays({
		work: (input.work ?? []).map(([start, end, offset = 60, offsetOut = offset]) => ({
			start: instant(start),
			end: end === null ? null : instant(end),
			clockInOffsetMinutes: offset,
			clockOutOffsetMinutes: end === null ? null : offsetOut,
		})),
		shifts: (input.shifts ?? []).map(([start, end], index) => ({
			id: `s${index}`,
			start: instant(start),
			end: instant(end),
		})),
		now: input.now ?? NOW,
		timezone: ZONE,
		coveredFuture: input.covered ?? ALL_PAST,
	}).restBeside(parsePlainDate(day));
	const hours = (milliseconds: number | null) =>
		milliseconds === null ? "none" : `${milliseconds / 3_600_000}h`;
	const text = (side: RestSide) =>
		`${hours(side.milliseconds)}${side.open ? " open" : ""}${
			side.knownMilliseconds === null ? "" : `, known ${hours(side.knownMilliseconds)}`
		}`;
	return { before: text(before), after: text(after) };
}

describe("restBeside (#2126)", () => {
	it("measures from the end of the last work before and to the start of the first after", () => {
		expect(
			restBeside("2026-02-03", {
				work: [
					["2026-02-02T06:00", "2026-02-02T10:00"],
					["2026-02-02T13:00", "2026-02-02T17:30"],
					["2026-02-04T08:00", "2026-02-04T09:00"],
					["2026-02-04T10:00", "2026-02-04T16:00"],
				],
			}),
		).toEqual({ before: "6.5h", after: "8h" });
	});

	it("finds no work where the neighbouring days are free", () => {
		expect(
			restBeside("2026-02-05", {
				work: [
					["2026-02-02T08:00", "2026-02-02T16:00"],
					["2026-02-08T08:00", "2026-02-08T16:00"],
				],
			}),
		).toEqual({ before: "none", after: "none" });
	});

	it("starts after overnight work into the day before, however long before it began", () => {
		expect(
			restBeside("2026-02-04", {
				work: [
					["2026-02-02T22:00", "2026-02-03T06:00"],
					["2026-02-05T22:00", "2026-02-06T06:00"],
				],
			}),
		).toEqual({ before: "18h", after: "22h" });
	});

	it("is nothing where work ends or starts at the day's midnight", () => {
		expect(
			restBeside("2026-02-03", {
				work: [["2026-02-02T16:00", "2026-02-03T00:00"]],
				shifts: [["2026-02-04T00:00", "2026-02-04T06:00"]],
				now: at("2026-02-03T08:00"),
				covered: { start: "2026-02-01", endExclusive: "2026-02-08" },
			}),
		).toEqual({ before: "0h", after: "0h" });
	});

	it("counts the hours that passed over a DST change between the day and the work", () => {
		// 2026-10-25 02:00–03:00 repeats: from Saturday's end to 10:30 is 11.5 hours, not 10.5.
		expect(
			restBeside("2026-10-24", {
				work: [["2026-10-25T10:30:00+01:00", "2026-10-25T16:00:00+01:00", 60]],
				now: at("2026-11-11T12:00"),
			}).after,
		).toBe("11.5h");
		// 2026-03-29 02:00–03:00 is left out: to 11:30 it is 10.5 hours, not 11.5.
		expect(
			restBeside("2026-03-28", {
				work: [["2026-03-29T11:30:00+02:00", "2026-03-29T16:00:00+02:00", 120]],
				now: at("2026-04-11T12:00"),
			}).after,
		).toBe("10.5h");
		expect(
			restBeside("2026-03-28", {
				shifts: [["2026-03-29T11:30", "2026-03-29T16:00"]],
				now: at("2026-03-20T12:00"),
				covered: { start: "2026-03-20", endExclusive: "2026-04-20" },
			}).after,
		).toBe("10.5h");
	});

	it("takes the day's midnight from the offset of work recorded elsewhere", () => {
		// New York (−05:00): work ends Monday 13:00 and starts Wednesday 07:00 local.
		expect(
			restBeside("2026-02-03", {
				work: [
					["2026-02-02T08:00:00-05:00", "2026-02-02T13:00:00-05:00", -300],
					["2026-02-04T07:00:00-05:00", "2026-02-04T12:00:00-05:00", -300],
				],
			}),
		).toEqual({ before: "11h", after: "7h" });
	});

	it("counts recorded work and its shift once", () => {
		// Worked 08:00–16:00 of a shift planned 08:00–20:00, whose rest is still ahead; tomorrow free.
		expect(
			restBeside("2026-02-12", {
				work: [["2026-02-11T08:00", "2026-02-11T11:00"]],
				shifts: [
					["2026-02-11T08:00", "2026-02-11T20:00"],
					["2026-02-10T08:00", "2026-02-10T23:00"],
				],
				covered: { start: "2026-02-09", endExclusive: "2026-02-16" },
			}).before,
		).toBe("4h");
		// Once over, only what was recorded ends the rest; a plan nobody worked never does.
		expect(
			restBeside("2026-02-12", {
				work: [["2026-02-11T08:00", "2026-02-11T16:00"]],
				shifts: [
					["2026-02-11T08:00", "2026-02-11T20:00"],
					["2026-02-13T06:00", "2026-02-13T14:00"],
				],
				now: at("2026-02-20T12:00"),
				covered: { start: "2026-02-09", endExclusive: "2026-02-16" },
			}),
		).toEqual({ before: "8h", after: "none" });
	});

	it("marks a running clock-in, whose end moves with now", () => {
		expect(
			restBeside("2026-02-12", {
				work: [["2026-02-11T08:00", null]],
				covered: { start: "2026-02-09", endExclusive: "2026-02-16" },
			}).before,
		).toBe("12h open");
		// Its shift still runs to a fixed end.
		expect(
			restBeside("2026-02-12", {
				work: [["2026-02-11T08:00", null]],
				shifts: [["2026-02-11T08:00", "2026-02-11T18:00"]],
				covered: { start: "2026-02-09", endExclusive: "2026-02-16" },
			}).before,
		).toBe("6h");
	});

	it("knows the rest only as far as a roster covers the neighbouring days", () => {
		const covered = { start: "2026-02-16", endExclusive: "2026-02-18" };
		expect(restBeside("2026-02-16", { covered })).toEqual({
			before: "none, known 0h",
			after: "none, known 24h",
		});
		expect(restBeside("2026-02-17", { covered })).toEqual({
			before: "none, known 24h",
			after: "none, known 0h",
		});
		// Today is known up to now; days before it are known.
		expect(restBeside("2026-02-10", {})).toEqual({ before: "none", after: "none, known 12h" });
		// Planned work on a day without a roster still ends the rest.
		expect(
			restBeside("2026-02-17", { covered, shifts: [["2026-02-18T05:00", "2026-02-18T09:00"]] })
				.after,
		).toBe("5h, known 0h");
	});
});
