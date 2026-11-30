import { describe, expect, it } from "vitest";
import {
	type AssignedHolidayRange,
	applyAssignedHolidayAdjustmentsToRequirements,
	expandCustomAssignedHoliday,
	getAssignedHolidayDateKeys,
	getPresetHolidayExpansionYears,
	mergeAssignedCustomHolidays,
	uniteOccurrence,
	withinEffectiveWindow,
} from "./assigned-holidays";

const singleDayHoliday: AssignedHolidayRange = {
	id: "holiday-1",
	name: "Labor Day",
	startDate: new Date("2026-05-01T00:00:00.000Z"),
	endDate: new Date("2026-05-01T23:59:59.999Z"),
};

const christmasHoliday = {
	id: "holiday-christmas",
	name: "Christmas Day",
	organizationId: "org-1",
	startDate: new Date("2024-12-25T00:00:00.000Z"),
	endDate: new Date("2024-12-25T23:59:59.999Z"),
	categoryId: "category-1",
	description: "Annual Christmas holiday",
	isActive: true,
	recurrenceType: "yearly" as const,
	recurrenceRule: JSON.stringify({ month: 12, day: 25 }),
	recurrenceEndDate: null,
};

describe("assigned holiday requirement adjustments", () => {
	it("sets required minutes to zero on an assigned holiday", () => {
		expect(
			applyAssignedHolidayAdjustmentsToRequirements(
				{
					"2026-05-01": {
						requiredMinutes: 480,
						policyId: "policy-1",
						policyName: "Standard Hours",
					},
				},
				[singleDayHoliday],
			),
		).toEqual({
			"2026-05-01": {
				requiredMinutes: 0,
				policyId: "policy-1",
				policyName: "Standard Hours",
			},
		});
	});

	it("zeros every overlapping required date for a multi-day holiday", () => {
		const adjusted = applyAssignedHolidayAdjustmentsToRequirements(
			{
				"2026-05-04": {
					requiredMinutes: 480,
					policyId: "policy-1",
					policyName: "Standard Hours",
				},
				"2026-05-05": {
					requiredMinutes: 360,
					policyId: "policy-1",
					policyName: "Standard Hours",
				},
				"2026-05-06": {
					requiredMinutes: 480,
					policyId: "policy-1",
					policyName: "Standard Hours",
				},
			},
			[
				{
					id: "holiday-2",
					name: "Company Shutdown",
					startDate: new Date("2026-05-04T00:00:00.000Z"),
					endDate: new Date("2026-05-05T23:59:59.999Z"),
				},
			],
		);

		expect(adjusted["2026-05-04"]?.requiredMinutes).toBe(0);
		expect(adjusted["2026-05-05"]?.requiredMinutes).toBe(0);
		expect(adjusted["2026-05-06"]?.requiredMinutes).toBe(480);
	});

	it("does not create requirement entries for holiday dates without policy requirements", () => {
		expect(applyAssignedHolidayAdjustmentsToRequirements({}, [singleDayHoliday])).toEqual({});
	});

	it("expands assigned holiday ranges into UTC date keys", () => {
		expect(
			getAssignedHolidayDateKeys([
				{
					id: "holiday-3",
					name: "Two Day Holiday",
					startDate: new Date("2026-12-24T00:00:00.000Z"),
					endDate: new Date("2026-12-25T23:59:59.999Z"),
				},
			]),
		).toEqual(new Set(["2026-12-24", "2026-12-25"]));
	});

	it("expands yearly custom assigned holidays into the requested year", () => {
		const expanded = expandCustomAssignedHoliday(
			{
				id: "holiday-6",
				name: "Labor Day",
				organizationId: "org-1",
				startDate: new Date("2024-05-01T00:00:00.000Z"),
				endDate: new Date("2024-05-01T23:59:59.999Z"),
				categoryId: "category-1",
				description: "Recurring labor day",
				isActive: true,
				recurrenceType: "yearly",
				recurrenceRule: JSON.stringify({ month: 5, day: 1 }),
				recurrenceEndDate: null,
			},
			{
				startDate: new Date("2026-05-01T00:00:00.000Z"),
				endDate: new Date("2026-05-31T23:59:59.999Z"),
			},
		);

		expect(expanded).toHaveLength(1);
		expect(expanded[0]).toMatchObject({
			id: "holiday-6-2026",
			name: "Labor Day",
			categoryId: "category-1",
			description: "Recurring labor day",
		});
		expect(expanded[0]?.startDate.toISOString()).toBe("2026-05-01T00:00:00.000Z");
		expect(expanded[0]?.endDate.toISOString()).toBe("2026-05-01T23:59:59.999Z");
		expect(
			applyAssignedHolidayAdjustmentsToRequirements(
				{
					"2026-05-01": {
						requiredMinutes: 480,
						policyId: "policy-1",
						policyName: "Standard Hours",
					},
				},
				expanded,
			)["2026-05-01"]?.requiredMinutes,
		).toBe(0);
	});

	it("includes the previous UTC year when selecting preset holiday expansion years", () => {
		expect(
			getPresetHolidayExpansionYears(
				new Date("2027-01-01T00:00:00.000Z"),
				new Date("2027-01-31T23:59:59.999Z"),
			),
		).toEqual([2026, 2027]);
	});

	it("expands active custom holidays from assigned categories", () => {
		const holidays = mergeAssignedCustomHolidays({
			directAssignments: [],
			categoryAssignments: [
				{
					category: {
						organizationId: "org-1",
						isActive: true,
						holidays: [
							{
								id: "holiday-category-only",
								name: "Company Day",
								organizationId: "org-1",
								startDate: new Date("2026-06-01T00:00:00.000Z"),
								endDate: new Date("2026-06-01T23:59:59.999Z"),
								categoryId: "category-1",
								description: "Category assigned holiday",
								isActive: true,
								recurrenceType: "none" as const,
								recurrenceRule: null,
								recurrenceEndDate: null,
							},
						],
					},
				},
			],
			organizationId: "org-1",
			startDate: new Date("2026-06-01T00:00:00.000Z"),
			endDate: new Date("2026-06-30T23:59:59.999Z"),
		});

		expect(holidays).toHaveLength(1);
		expect(holidays[0]).toMatchObject({
			id: "holiday-category-only",
			name: "Company Day",
			categoryId: "category-1",
			description: "Category assigned holiday",
		});
	});

	it("dedupes a custom holiday assigned directly and through a category", () => {
		const holidays = mergeAssignedCustomHolidays({
			directAssignments: [{ holiday: christmasHoliday }],
			categoryAssignments: [
				{
					category: {
						organizationId: "org-1",
						isActive: true,
						holidays: [christmasHoliday],
					},
				},
			],
			organizationId: "org-1",
			startDate: new Date("2026-12-01T00:00:00.000Z"),
			endDate: new Date("2026-12-31T23:59:59.999Z"),
		});

		expect(holidays).toHaveLength(1);
		expect(holidays[0]).toMatchObject({
			id: "holiday-christmas-2026",
			name: "Christmas Day",
		});
	});

	it("preserves yearly recurrence for category-expanded custom holidays", () => {
		const holidays = mergeAssignedCustomHolidays({
			directAssignments: [],
			categoryAssignments: [
				{
					category: {
						organizationId: "org-1",
						isActive: true,
						holidays: [christmasHoliday],
					},
				},
			],
			organizationId: "org-1",
			startDate: new Date("2026-12-01T00:00:00.000Z"),
			endDate: new Date("2026-12-31T23:59:59.999Z"),
		});

		expect(holidays).toHaveLength(1);
		expect(holidays[0]?.id).toBe("holiday-christmas-2026");
		expect(holidays[0]?.startDate.toISOString()).toBe("2026-12-25T00:00:00.000Z");
		expect(holidays[0]?.endDate.toISOString()).toBe("2026-12-25T23:59:59.999Z");
		expect(holidays[0]?.metadata?.isRecurring).toBe(true);
	});

	it("does not expand yearly category holidays before the original start year", () => {
		const holidays = mergeAssignedCustomHolidays({
			directAssignments: [],
			categoryAssignments: [
				{
					category: {
						organizationId: "org-1",
						isActive: true,
						holidays: [christmasHoliday],
					},
				},
			],
			organizationId: "org-1",
			startDate: new Date("2023-12-01T00:00:00.000Z"),
			endDate: new Date("2023-12-31T23:59:59.999Z"),
		});

		expect(holidays).toEqual([]);
	});
});

describe("assignment effective windows", () => {
	const shutdown: AssignedHolidayRange = {
		id: "holiday-4",
		name: "New Year Shutdown",
		startDate: new Date("2026-12-29T00:00:00.000Z"),
		endDate: new Date("2027-01-03T23:59:59.999Z"),
	};
	const dates = (ranges: AssignedHolidayRange[]) =>
		ranges.map((range) => [range.startDate.toISOString(), range.endDate.toISOString()]);
	const until = (date: string) => ({
		effectiveFrom: null,
		effectiveUntil: new Date(`${date}T23:59:59.999Z`),
	});
	const from = (date: string) => ({
		effectiveFrom: new Date(`${date}T00:00:00.000Z`),
		effectiveUntil: null,
	});

	it("keeps an occurrence as it is within the window", () => {
		expect(withinEffectiveWindow(shutdown, { effectiveFrom: null, effectiveUntil: null })).toBe(
			shutdown,
		);
		expect(withinEffectiveWindow(shutdown, from("2026-12-29"))).toBe(shutdown);
	});

	it("keeps only the days of an occurrence inside the window", () => {
		const first = withinEffectiveWindow(shutdown, from("2027-01-01"));
		const last = withinEffectiveWindow(shutdown, until("2026-12-30"));
		expect(dates([first, last].flatMap((range) => range ?? []))).toEqual([
			["2027-01-01T00:00:00.000Z", "2027-01-03T23:59:59.999Z"],
			["2026-12-29T00:00:00.000Z", "2026-12-30T23:59:59.999Z"],
		]);
		// An end stored as the day's midnight is inclusive.
		expect(
			withinEffectiveWindow(shutdown, {
				effectiveFrom: null,
				effectiveUntil: new Date("2026-12-30T00:00:00.000Z"),
			}),
		).toEqual(last);
	});

	it("skips an occurrence outside the window", () => {
		expect(withinEffectiveWindow(shutdown, until("2026-12-28"))).toBeNull();
		expect(withinEffectiveWindow(shutdown, from("2027-01-04"))).toBeNull();
	});

	it("unites the parts several assignments give of one occurrence", () => {
		const part = (startDate: string, endDate: string) => ({
			...shutdown,
			startDate: new Date(`${startDate}T00:00:00.000Z`),
			endDate: new Date(`${endDate}T23:59:59.999Z`),
		});
		const first = part("2026-12-29", "2026-12-30");
		const last = part("2027-01-01", "2027-01-03");
		const apart = uniteOccurrence([last, first]);
		expect(dates(apart)).toEqual(dates([first, last]));
		expect(new Set(apart.map((range) => range.id)).size).toBe(2);
		expect(dates(uniteOccurrence([first, part("2026-12-30", "2027-01-01"), last]))).toEqual(
			dates([shutdown]),
		);
		expect(dates(uniteOccurrence([first, part("2026-12-31", "2026-12-31")]))).toEqual(
			dates([part("2026-12-29", "2026-12-31")]),
		);
		expect(uniteOccurrence([first, shutdown, last])).toEqual([shutdown]);
	});
});

describe("legacy yearly holiday recovery", () => {
	it.each([JSON.stringify({ month: 2, day: 24 }), null, "invalid json"])(
		"uses the saved December 24 date when the rule is %s",
		(recurrenceRule) => {
			const holidays = expandCustomAssignedHoliday(
				{
					...christmasHoliday,
					name: "Weihnachten",
					startDate: new Date("2026-12-24T00:00:00Z"),
					endDate: new Date("2026-12-24T00:00:00Z"),
					recurrenceRule,
				},
				{
					startDate: new Date("2026-12-01T00:00:00Z"),
					endDate: new Date("2027-12-31T23:59:59Z"),
				},
			);
			expect([...getAssignedHolidayDateKeys(holidays)]).toEqual(["2026-12-24", "2027-12-24"]);
		},
	);
});
