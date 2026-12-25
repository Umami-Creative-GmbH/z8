import { expect, it } from "vitest";
import type { ExternalCalendarEvent } from "../types";
import { detectConflicts } from "./conflict-detector";

it("writes conflict dates in English like the message, whatever the server's language is", () => {
	const event = {
		title: "Offsite",
		status: "confirmed",
		startDate: new Date(2026, 9, 30, 12),
		endDate: new Date(2026, 9, 31, 12),
	} as ExternalCalendarEvent;

	const [overlap] = detectConflicts(
		{ startDate: new Date(2026, 9, 30, 12), endDate: new Date(2026, 9, 31, 12) },
		[event],
	);
	const [adjacent] = detectConflicts(
		{ startDate: new Date(2026, 9, 29, 12), endDate: new Date(2026, 9, 30, 12) },
		[event],
	);

	expect(overlap?.message).toBe('Overlaps with "Offsite" on 10/30/2026 - 10/31/2026');
	expect(adjacent?.message).toBe('Adjacent to "Offsite" on 10/30/2026');
});
