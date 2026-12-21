import { describe, expect, it } from "vitest";
import {
	type CoverageRuleEvidence,
	type CoverageShiftEvidence,
	evaluateAbsenceCoverage,
	findAffectedShifts,
} from "./coverage-evidence";
import { type StoredCoworkerLeave, toCoverageLeave } from "./coworker-leave";

const TZ = "Europe/Berlin";
const REQUESTER = "emp-requester";

// 2026-05-04 is a Monday, 2026-05-05 a Tuesday.
const fullDay = {
	categoryId: "cat",
	startDate: "2026-05-04",
	startPeriod: "full_day" as const,
	endDate: "2026-05-04",
	endPeriod: "full_day" as const,
};

function partial(startDate: string, startTime: string, endDate: string, endTime: string) {
	return {
		categoryId: "cat",
		startDate,
		startPeriod: "am" as const,
		endDate,
		endPeriod: "am" as const,
		durationKind: "partial_day" as const,
		startTime,
		endTime,
	};
}

function shift(
	overrides: Partial<CoverageShiftEvidence> & Pick<CoverageShiftEvidence, "id">,
): CoverageShiftEvidence {
	return {
		employeeId: REQUESTER,
		subareaId: "front",
		subareaName: "Front desk",
		date: "2026-05-04",
		startTime: "09:00",
		endTime: "17:00",
		...overrides,
	};
}

function rule(overrides: Partial<CoverageRuleEvidence> = {}): CoverageRuleEvidence {
	return {
		subareaId: "front",
		subareaName: "Front desk",
		dayOfWeek: "monday",
		startTime: "09:00",
		endTime: "17:00",
		minimumStaffCount: 2,
		...overrides,
	};
}

function evaluate(input: {
	request?: Parameters<typeof evaluateAbsenceCoverage>[0]["request"];
	requesterShifts: CoverageShiftEvidence[];
	colleagueShifts?: CoverageShiftEvidence[];
	rules?: CoverageRuleEvidence[];
	leave?: StoredCoworkerLeave[];
	timezone?: string;
}) {
	return evaluateAbsenceCoverage({
		timezone: input.timezone ?? TZ,
		request: input.request ?? fullDay,
		requesterEmployeeId: REQUESTER,
		requesterShifts: input.requesterShifts,
		publishedShifts: [...input.requesterShifts, ...(input.colleagueShifts ?? [])],
		rules: input.rules ?? [rule()],
		leave: toCoverageLeave(input.leave ?? []),
	});
}

describe("evaluateAbsenceCoverage", () => {
	it("warns when a full-day absence drops published staffing below the rule minimum", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own" })],
			colleagueShifts: [shift({ id: "peer", employeeId: "emp-peer" })],
		});

		expect(result.coverage).toEqual({
			status: "complete",
			gaps: [],
			risks: [
				{
					date: "2026-05-04",
					subareaId: "front",
					subareaName: "Front desk",
					startTime: "09:00",
					endTime: "17:00",
					minimumStaffCount: 2,
					staffCountAfterAbsence: 1,
					shiftDate: "2026-05-04",
				},
			],
		});
		expect(result.affectedShifts).toEqual([
			{
				id: "own",
				subareaId: "front",
				subareaName: "Front desk",
				date: "2026-05-04",
				startTime: "09:00",
				endTime: "17:00",
				affectedStartTime: "09:00",
				affectedEndTime: "17:00",
			},
		]);
	});

	it("keeps the requester in staffing outside a same-day partial absence", () => {
		const result = evaluate({
			request: partial("2026-05-04", "09:00", "2026-05-04", "13:00"),
			requesterShifts: [shift({ id: "own", startTime: "09:00", endTime: "17:00" })],
			colleagueShifts: [shift({ id: "peer", employeeId: "emp-peer" })],
		});

		expect(result.affectedShifts).toEqual([
			expect.objectContaining({ id: "own", affectedStartTime: "09:00", affectedEndTime: "13:00" }),
		]);
		expect(result.coverage.risks).toEqual([
			expect.objectContaining({ startTime: "09:00", endTime: "13:00", staffCountAfterAbsence: 1 }),
		]);
		expect(result.coverage.status).toBe("complete");
	});

	it("does not affect a shift outside a partial absence on the same day", () => {
		const result = evaluate({
			request: partial("2026-05-04", "07:00", "2026-05-04", "09:00"),
			requesterShifts: [shift({ id: "own", startTime: "09:00", endTime: "17:00" })],
		});

		expect(result.affectedShifts).toEqual([]);
		expect(result.coverage).toEqual({ status: "complete", gaps: [], risks: [] });
	});

	it("affects an overnight shift from the previous date that runs into a full-day absence", () => {
		// Sunday 22:00 to Monday 06:00; a Monday rule covers 00:00-06:00.
		const result = evaluate({
			requesterShifts: [
				shift({ id: "night", date: "2026-05-03", startTime: "22:00", endTime: "06:00" }),
			],
			colleagueShifts: [
				shift({
					id: "peer-night",
					employeeId: "emp-peer",
					date: "2026-05-03",
					startTime: "22:00",
					endTime: "04:00",
				}),
			],
			rules: [rule({ startTime: "00:00", endTime: "06:00", minimumStaffCount: 1 })],
		});

		expect(result.affectedShifts).toEqual([
			expect.objectContaining({
				id: "night",
				date: "2026-05-03",
				affectedStartTime: "00:00",
				affectedEndTime: "06:00",
			}),
		]);
		expect(result.coverage).toEqual({
			status: "complete",
			gaps: [],
			risks: [
				expect.objectContaining({
					date: "2026-05-04",
					startTime: "04:00",
					endTime: "06:00",
					minimumStaffCount: 1,
					staffCountAfterAbsence: 0,
				}),
			],
		});
	});

	it("evaluates an overnight partial absence across both dates' rules", () => {
		// Monday 20:00 to Tuesday 02:00 on a Monday 18:00-02:00 shift.
		const result = evaluate({
			request: partial("2026-05-04", "20:00", "2026-05-05", "02:00"),
			requesterShifts: [shift({ id: "late", startTime: "18:00", endTime: "02:00" })],
			colleagueShifts: [
				shift({ id: "peer", employeeId: "emp-peer", startTime: "18:00", endTime: "23:00" }),
			],
			rules: [
				rule({ startTime: "18:00", endTime: "23:59", minimumStaffCount: 1 }),
				rule({ dayOfWeek: "tuesday", startTime: "00:00", endTime: "02:00", minimumStaffCount: 1 }),
			],
		});

		expect(result.affectedShifts).toEqual([
			expect.objectContaining({ affectedStartTime: "20:00", affectedEndTime: "02:00" }),
		]);
		// The Monday rule ending 23:59 runs to midnight, so the rules cover the night without a gap
		// and the equal understaffing on both sides of midnight is one interval.
		expect(result.coverage).toEqual({
			status: "complete",
			gaps: [],
			risks: [
				expect.objectContaining({
					date: "2026-05-04",
					startTime: "23:00",
					endTime: "02:00",
					staffCountAfterAbsence: 0,
				}),
			],
		});
	});

	it("reports each change of staffing inside a shift separately", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own" })],
			colleagueShifts: [
				shift({ id: "a", employeeId: "emp-a", startTime: "09:00", endTime: "17:00" }),
				shift({ id: "b", employeeId: "emp-b", startTime: "09:00", endTime: "11:00" }),
			],
			rules: [rule({ minimumStaffCount: 3 })],
		});

		expect(result.coverage.risks).toEqual([
			expect.objectContaining({ startTime: "09:00", endTime: "11:00", staffCountAfterAbsence: 2 }),
			expect.objectContaining({ startTime: "11:00", endTime: "17:00", staffCountAfterAbsence: 1 }),
		]);
	});

	it("checks overlapping rules against their highest minimum", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own" })],
			colleagueShifts: [shift({ id: "a", employeeId: "emp-a" })],
			rules: [
				rule({ minimumStaffCount: 1 }),
				rule({ startTime: "12:00", endTime: "14:00", minimumStaffCount: 2 }),
			],
		});

		expect(result.coverage.risks).toEqual([
			expect.objectContaining({
				startTime: "12:00",
				endTime: "14:00",
				minimumStaffCount: 2,
				staffCountAfterAbsence: 1,
			}),
		]);
	});

	it("counts distinct colleagues in the same subarea only, ignoring open shifts", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own" })],
			colleagueShifts: [
				shift({ id: "a1", employeeId: "emp-a", startTime: "09:00", endTime: "13:00" }),
				shift({ id: "a2", employeeId: "emp-a", startTime: "13:00", endTime: "17:00" }),
				shift({ id: "open", employeeId: null }),
				shift({ id: "elsewhere", employeeId: "emp-b", subareaId: "kitchen" }),
			],
		});

		expect(result.coverage.risks).toEqual([
			expect.objectContaining({ startTime: "09:00", endTime: "17:00", staffCountAfterAbsence: 1 }),
		]);
	});

	it("marks affected work without any applicable rule as incomplete", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own" })],
			rules: [rule({ dayOfWeek: "tuesday" }), rule({ subareaId: "kitchen" })],
		});

		expect(result.coverage).toEqual({ status: "incomplete", gaps: ["rules_missing"], risks: [] });
	});

	it("keeps known warnings when rules cover only part of the affected work", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own", startTime: "08:00", endTime: "18:00" })],
			rules: [rule({ minimumStaffCount: 1 })],
		});

		expect(result.coverage).toEqual({
			status: "incomplete",
			gaps: ["rules_partial"],
			risks: [expect.objectContaining({ startTime: "09:00", endTime: "17:00" })],
		});
	});

	it("marks shifts with unreadable times as unsupported evidence", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own" }), shift({ id: "broken", startTime: "9 am" })],
			colleagueShifts: [shift({ id: "peer", employeeId: "emp-peer" })],
		});

		expect(result.coverage.status).toBe("incomplete");
		expect(result.coverage.gaps).toEqual(["unsupported"]);
		expect(result.coverage.risks).toHaveLength(1);
	});

	it("marks an invalid partial-day request as unsupported", () => {
		const result = evaluate({
			request: partial("2026-05-04", "13:00", "2026-05-04", "09:00"),
			requesterShifts: [shift({ id: "own" })],
		});

		expect(result.affectedShifts).toEqual([]);
		expect(result.coverage).toEqual({ status: "incomplete", gaps: ["unsupported"], risks: [] });
	});

	it("reads legacy half-day periods as noon boundaries", () => {
		const result = evaluate({
			request: { ...fullDay, startPeriod: "pm", endPeriod: "pm" },
			requesterShifts: [shift({ id: "own" })],
			colleagueShifts: [shift({ id: "peer", employeeId: "emp-peer" })],
		});

		expect(result.affectedShifts).toEqual([
			expect.objectContaining({ affectedStartTime: "12:00", affectedEndTime: "17:00" }),
		]);
		expect(result.coverage.risks).toEqual([
			expect.objectContaining({ startTime: "12:00", endTime: "17:00" }),
		]);
	});

	it("judges wall-clock times in the organization's zone", () => {
		const newYork = evaluate({
			timezone: "America/New_York",
			request: partial("2026-05-04", "09:00", "2026-05-04", "10:00"),
			requesterShifts: [shift({ id: "own" })],
		});

		expect(newYork.affectedShifts).toEqual([
			expect.objectContaining({ affectedStartTime: "09:00", affectedEndTime: "10:00" }),
		]);
		expect(newYork.coverage.risks).toEqual([
			expect.objectContaining({ date: "2026-05-04", startTime: "09:00", endTime: "10:00" }),
		]);
	});

	it("exposes no colleague identities", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own" })],
			colleagueShifts: [shift({ id: "peer-shift", employeeId: "emp-peer" })],
		});

		const serialized = JSON.stringify(result);
		expect(serialized).not.toContain("emp-peer");
		expect(serialized).not.toContain("peer-shift");
		expect(serialized).not.toContain(REQUESTER);
	});
});

describe("findAffectedShifts", () => {
	it("finds only the requester's shifts the absence overlaps, including the night before", () => {
		const { affected, unsupported } = findAffectedShifts({
			timezone: TZ,
			request: fullDay,
			requesterShifts: [
				shift({ id: "before", date: "2026-05-03", startTime: "08:00", endTime: "16:00" }),
				shift({ id: "night", date: "2026-05-03", startTime: "22:00", endTime: "02:00" }),
				shift({ id: "day" }),
			],
		});

		expect(affected.map((item) => item.id)).toEqual(["night", "day"]);
		expect(unsupported).toBe(false);
	});
});

describe("evaluateAbsenceCoverage at midnight", () => {
	// Rule times stop at 23:59; such a rule runs to the end of its day.
	it("treats a rule ending at 23:59 as covering a shift that ends at midnight", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own", startTime: "16:00", endTime: "00:00" })],
			colleagueShifts: [
				shift({ id: "peer", employeeId: "emp-peer", startTime: "16:00", endTime: "00:00" }),
			],
			rules: [rule({ startTime: "16:00", endTime: "23:59", minimumStaffCount: 1 })],
		});

		expect(result.coverage).toEqual({ status: "complete", gaps: [], risks: [] });
	});

	it("covers an overnight shift with rules for each side of midnight", () => {
		const result = evaluate({
			request: { ...fullDay, endDate: "2026-05-05" },
			requesterShifts: [shift({ id: "own", startTime: "22:00", endTime: "06:00" })],
			colleagueShifts: [
				shift({ id: "peer", employeeId: "emp-peer", startTime: "22:00", endTime: "06:00" }),
			],
			rules: [
				rule({ startTime: "22:00", endTime: "23:59", minimumStaffCount: 1 }),
				rule({ dayOfWeek: "tuesday", startTime: "00:00", endTime: "06:00", minimumStaffCount: 1 }),
			],
		});

		expect(result.coverage).toEqual({ status: "complete", gaps: [], risks: [] });
	});

	it("reports understaffing up to midnight under a rule ending at 23:59", () => {
		const result = evaluate({
			requesterShifts: [shift({ id: "own", startTime: "16:00", endTime: "00:00" })],
			rules: [rule({ startTime: "16:00", endTime: "23:59", minimumStaffCount: 1 })],
		});

		expect(result.coverage.status).toBe("complete");
		expect(result.coverage.risks).toEqual([
			expect.objectContaining({ startTime: "16:00", endTime: "00:00", staffCountAfterAbsence: 0 }),
		]);
	});
});

describe("evaluateAbsenceCoverage with coworkers' leave (#2275)", () => {
	// 2026-05-08 is a Friday.
	const FRIDAY = "2026-05-08";
	const fridayOff = { ...fullDay, startDate: FRIDAY, endDate: FRIDAY };
	const fridayRule = rule({ dayOfWeek: "friday", minimumStaffCount: 3 });
	const team = ["emp-a", "emp-b", "emp-c"].map((employeeId) =>
		shift({ id: `shift-${employeeId}`, employeeId, date: FRIDAY }),
	);
	const own = shift({ id: "own", date: FRIDAY });

	/** Explicit hours as stored: a morning marker whose canonical record keeps the hours. */
	function hours(
		startDate: string,
		startTime: string,
		endTime: string,
		overrides: Partial<StoredCoworkerLeave> = {},
	): StoredCoworkerLeave {
		return {
			employeeId: "emp-a",
			status: "approved",
			startDate,
			endDate: startDate,
			startPeriod: "am",
			endPeriod: "am",
			requiresWorkTime: false,
			recorded: {
				startAt: `${startDate}T${startTime}:00Z`,
				endAt: `${startDate}T${endTime}:00Z`,
			},
			...overrides,
		};
	}

	function friday(leave: StoredCoworkerLeave[], rules = [fridayRule]) {
		return evaluate({
			request: fridayOff,
			requesterShifts: [own],
			colleagueShifts: team,
			rules,
			leave,
		}).coverage;
	}

	it("finds the shortage the published roster alone misses, only while a coworker is on leave", () => {
		expect(friday([])).toEqual({ status: "complete", gaps: [], risks: [] });
		expect(friday([hours(FRIDAY, "14:00", "16:00")])).toEqual({
			status: "complete",
			gaps: [],
			risks: [
				{
					date: FRIDAY,
					subareaId: "front",
					subareaName: "Front desk",
					startTime: "14:00",
					endTime: "16:00",
					minimumStaffCount: 3,
					staffCountAfterAbsence: 2,
					shiftDate: FRIDAY,
				},
			],
		});
	});

	it("subtracts leave from an overnight shift only during its hours on the following date", () => {
		const night = { date: FRIDAY, startTime: "22:00", endTime: "06:00" };
		const rules = [
			rule({ dayOfWeek: "friday", startTime: "22:00", endTime: "23:59", minimumStaffCount: 1 }),
			rule({ dayOfWeek: "saturday", startTime: "00:00", endTime: "06:00", minimumStaffCount: 2 }),
		];
		const overnight = (
			leave: StoredCoworkerLeave[],
			request = { ...fridayOff, endDate: "2026-05-09" },
		) =>
			evaluate({
				request,
				requesterShifts: [shift({ id: "own", ...night })],
				colleagueShifts: [
					shift({ id: "a", employeeId: "emp-a", ...night }),
					shift({ id: "b", employeeId: "emp-b", ...night }),
				],
				rules,
				leave,
			}).coverage;
		const expected = {
			status: "complete",
			gaps: [],
			risks: [
				expect.objectContaining({
					date: "2026-05-09",
					startTime: "01:00",
					endTime: "03:00",
					minimumStaffCount: 2,
					staffCountAfterAbsence: 1,
					shiftDate: FRIDAY,
				}),
			],
		};
		expect(overnight([hours("2026-05-09", "01:00", "03:00")])).toEqual(expected);
		// Only Saturday is requested: the shift planned on Friday is still found.
		expect(
			overnight([hours("2026-05-09", "01:00", "03:00")], {
				...fridayOff,
				startDate: "2026-05-09",
				endDate: "2026-05-09",
			}),
		).toEqual(expected);
		// Leave touching the shift's end takes nobody off it.
		expect(overnight([hours("2026-05-09", "06:00", "08:00")])).toEqual({
			status: "complete",
			gaps: [],
			risks: [],
		});
	});

	it("reads leave entered as overnight hours from its record, not from its start day", () => {
		const result = evaluate({
			request: { ...fridayOff, startDate: "2026-05-09", endDate: "2026-05-09" },
			requesterShifts: [
				shift({ id: "own", date: "2026-05-09", startTime: "00:00", endTime: "04:00" }),
			],
			colleagueShifts: [
				shift({
					id: "a",
					employeeId: "emp-a",
					date: "2026-05-09",
					startTime: "00:00",
					endTime: "04:00",
				}),
			],
			rules: [
				rule({ dayOfWeek: "saturday", startTime: "00:00", endTime: "04:00", minimumStaffCount: 1 }),
			],
			leave: [
				hours(FRIDAY, "22:00", "02:00", {
					recorded: { startAt: `${FRIDAY}T22:00:00Z`, endAt: "2026-05-09T02:00:00Z" },
				}),
			],
		});
		expect(result.coverage).toEqual({
			status: "complete",
			gaps: [],
			risks: [expect.objectContaining({ startTime: "00:00", endTime: "02:00" })],
		});
	});

	it("subtracts full days and verified half days", () => {
		const day = { employeeId: "emp-a", status: "approved", startDate: FRIDAY, endDate: FRIDAY };
		const atWork = { requiresWorkTime: false };
		expect(
			friday([{ ...day, ...atWork, startPeriod: "full_day", endPeriod: "full_day" }]).risks,
		).toEqual([expect.objectContaining({ startTime: "09:00", endTime: "17:00" })]);
		expect(friday([{ ...day, ...atWork, startPeriod: "pm", endPeriod: "pm" }])).toEqual({
			status: "complete",
			gaps: [],
			risks: [expect.objectContaining({ startTime: "12:00", endTime: "17:00" })],
		});
		expect(
			friday([
				{
					...day,
					...atWork,
					startPeriod: "am",
					endPeriod: "am",
					recorded: { startAt: `${FRIDAY}T00:00:00Z`, endAt: `${FRIDAY}T11:59:59.999Z` },
				},
			]),
		).toEqual({
			status: "complete",
			gaps: [],
			risks: [expect.objectContaining({ startTime: "09:00", endTime: "12:00" })],
		});
	});

	it("counts a coworker with overlapping leave and shifts once", () => {
		const result = evaluate({
			request: fridayOff,
			requesterShifts: [own],
			colleagueShifts: [...team, shift({ id: "again", employeeId: "emp-a", date: FRIDAY })],
			rules: [fridayRule],
			leave: [hours(FRIDAY, "13:00", "15:00"), hours(FRIDAY, "14:00", "16:00")],
		});
		expect(result.coverage.risks).toEqual([
			expect.objectContaining({ startTime: "13:00", endTime: "16:00", staffCountAfterAbsence: 2 }),
		]);
	});

	it("never subtracts rejected, cancelled or work-time-required absences", () => {
		expect(
			friday([
				hours(FRIDAY, "14:00", "16:00", { status: "rejected" }),
				hours(FRIDAY, "14:00", "16:00", { status: "cancelled" }),
				hours(FRIDAY, "14:00", "16:00", { requiresWorkTime: true }),
			]),
		).toEqual({ status: "complete", gaps: [], risks: [] });
	});

	it("keeps pending and unverifiable leave uncertain without subtracting it", () => {
		const uncertain = { status: "incomplete", gaps: ["leave_unverified"], risks: [] };
		expect(friday([hours(FRIDAY, "14:00", "16:00", { status: "pending" })])).toEqual(uncertain);
		expect(friday([hours(FRIDAY, "14:00", "16:00", { recorded: null })])).toEqual(uncertain);
		// The record disagrees with the stored day, so neither proves the hours.
		expect(
			friday([
				hours(FRIDAY, "14:00", "16:00", {
					recorded: { startAt: "2026-05-07T14:00:00Z", endAt: "2026-05-07T16:00:00Z" },
				}),
			]),
		).toEqual(uncertain);
	});

	it("keeps proven shortages next to uncertain leave, which a verified day off settles", () => {
		const unverified = hours(FRIDAY, "14:00", "16:00", { employeeId: "emp-b", recorded: null });
		expect(friday([hours(FRIDAY, "10:00", "11:00"), unverified])).toEqual({
			status: "incomplete",
			gaps: ["leave_unverified"],
			risks: [expect.objectContaining({ startTime: "10:00", endTime: "11:00" })],
		});
		const dayOff = { ...unverified, startPeriod: "full_day", endPeriod: "full_day" };
		expect(friday([unverified, dayOff]).gaps).toEqual([]);
	});

	it("ignores uncertain leave of people who do not staff the affected work", () => {
		expect(
			friday([hours(FRIDAY, "14:00", "16:00", { employeeId: "emp-elsewhere", recorded: null })]),
		).toEqual({ status: "complete", gaps: [], risks: [] });
	});

	it("does not stretch a shift that a DST gap inverts into the next day", () => {
		// Berlin skips 02:00-03:00 on Sunday 2026-03-29, so 02:30 falls after 03:15.
		const sunday = "2026-03-29";
		const result = evaluate({
			request: { ...fullDay, startDate: sunday, endDate: sunday },
			requesterShifts: [shift({ id: "own", date: sunday })],
			colleagueShifts: [
				shift({
					id: "gap",
					employeeId: "emp-a",
					date: sunday,
					startTime: "02:30",
					endTime: "03:15",
				}),
			],
			rules: [rule({ dayOfWeek: "sunday", minimumStaffCount: 1 })],
		});
		expect(result.coverage).toEqual({
			status: "incomplete",
			gaps: ["unsupported"],
			risks: [expect.objectContaining({ startTime: "09:00", endTime: "17:00" })],
		});
	});

	it("keeps a night shift whole when a DST gap moves its end past its start", () => {
		// 02:45 does not exist on that Sunday in Berlin and reads as 03:45, after the 03:15 start.
		const sunday = "2026-03-29";
		const result = evaluate({
			request: { ...fullDay, startDate: sunday, endDate: sunday },
			requesterShifts: [shift({ id: "own", date: sunday })],
			colleagueShifts: [
				shift({
					id: "night",
					employeeId: "emp-a",
					date: sunday,
					startTime: "03:15",
					endTime: "02:45",
				}),
			],
			rules: [rule({ dayOfWeek: "sunday", minimumStaffCount: 1 })],
		});
		expect(result.coverage).toEqual({ status: "complete", gaps: [], risks: [] });
	});

	it("exposes nothing about who is on leave", () => {
		const serialized = JSON.stringify(friday([hours(FRIDAY, "14:00", "15:30")]));
		expect(serialized).not.toContain("emp-a");
	});

	it("does not call a rule spilling over midnight from the previous day covered", () => {
		expect(
			friday(
				[],
				[fridayRule, rule({ dayOfWeek: "thursday", startTime: "22:00", endTime: "10:00" })],
			).gaps,
		).toEqual(["unsupported"]);
	});
});
