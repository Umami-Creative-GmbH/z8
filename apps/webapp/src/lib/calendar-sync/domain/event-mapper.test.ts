import { describe, expect, it } from "vitest";
import type { AbsenceWithCategory } from "@/lib/absences/types";
import {
	mapAbsencesToICSEvents,
	mapAbsenceToCalendarEvent,
	mapAbsenceToICSEvent,
} from "./event-mapper";

const sickLeave: AbsenceWithCategory = {
	id: "absence-1",
	employeeId: "employee-1",
	startDate: "2026-10-12",
	startPeriod: "full_day",
	endDate: "2026-10-14",
	endPeriod: "full_day",
	status: "approved",
	notes: null,
	sickDetail: "with_certificate",
	category: {
		id: "category-sick",
		name: "Sick leave",
		type: "sick",
		color: null,
		countsAgainstVacation: false,
	},
	approvedBy: null,
	approvedAt: null,
	rejectionReason: null,
	createdAt: new Date("2026-10-12T07:00:00Z"),
};

describe("team feed events (#2470)", () => {
	it("name each person but never the category or the note", () => {
		const events = mapAbsencesToICSEvents(
			[
				{ ...sickLeave, notes: "Knee surgery", employeeName: "Anna Example" },
				{ ...sickLeave, id: "absence-2", employeeName: "Ben Example" },
			],
			{
				organizationId: "org-1",
				includeEmployeeName: true,
				titleTemplate: "{employeeName}: {categoryName}",
				descriptionTemplate: "{categoryName}",
			},
		);

		expect(events.map((event) => event.summary)).toEqual([
			"Anna Example - Absent",
			"Ben Example - Absent",
		]);
		expect(JSON.stringify(events)).not.toMatch(/sick|knee/i);
	});

	it("leave the type and note in an employee's own feed", () => {
		const [event] = mapAbsencesToICSEvents([{ ...sickLeave, notes: "Knee surgery" }], {
			organizationId: "org-1",
		});

		expect(event).toMatchObject({
			summary: "Out of Office - Sick leave",
			description: "Knee surgery",
		});
	});
});

describe("calendar events of sick leave (#982)", () => {
	it("never carry the sick detail or that a sick note is attached", () => {
		const options = { organizationId: "org-1", employeeName: "Anna Example" };
		for (const event of [
			mapAbsenceToCalendarEvent(sickLeave, options),
			mapAbsenceToICSEvent(sickLeave, options),
			mapAbsenceToICSEvent(sickLeave, { ...options, includeEmployeeName: true }),
		]) {
			const payload = JSON.stringify(event).toLowerCase();
			expect(payload).not.toContain("certificate");
			expect(payload).not.toContain("sick note");
		}
	});
});
