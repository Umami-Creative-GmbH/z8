import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import type { StatutoryAcknowledgementRecord } from "../acknowledgements";
import { type EveningEnding, eveningExceptionOf } from "./evening-exception";
import { nightWorkFindingsOf } from "./night-work";

const ZONE = "Europe/Berlin";
const at = (local: string) => Temporal.PlainDateTime.from(local).toZonedDateTime(ZONE).toInstant();
const date = (local: string) => new Date(at(local).epochMilliseconds);

/** A shift from 14:00 to 21:30 on 4 March. */
const [finding] = nightWorkFindingsOf({
	organizationId: "org-1",
	employeeId: "employee-1",
	timezone: ZONE,
	periods: [{ id: "limits-1", startsOn: "2027-01-01", endsOn: "2027-12-31" }],
	intervals: [
		{
			ref: "shift:a",
			start: at("2027-03-04T14:00"),
			end: at("2027-03-04T21:30"),
			workMinutes: 420,
			recorded: false,
		},
	],
	hoursOn: () => ({ startMinute: 1200, eveningEndMinute: 1320, endMinute: 360 }),
	judged: { start: "2027-03-04", endExclusive: "2027-03-05" },
});

const acknowledged = (
	when: string,
	receivedOn: string,
	options: Partial<StatutoryAcknowledgementRecord> = {},
): StatutoryAcknowledgementRecord => ({
	id: `acknowledged-${when}`,
	employeeId: "employee-1",
	kind: "maternity_evening_exception",
	findingKind: "muschg_evening_work",
	subjectKey: "shift:a",
	inputFingerprint: finding.inputFingerprint,
	acknowledgedBy: "admin",
	acknowledgedAt: date(when),
	reason: "conditions_confirmed",
	legalNote: null,
	metadata: { applicationReceivedOn: receivedOn },
	...options,
});
const ended = (recorded: string, withdrawn: string | null = null): EveningEnding => ({
	id: `ended-${recorded}`,
	recordedAt: date(recorded),
	withdrawnAt: withdrawn ? date(withdrawn) : null,
});

const judge = (
	acknowledgements: readonly StatutoryAcknowledgementRecord[],
	endings: readonly EveningEnding[] = [],
) => {
	const { covering, ended } = eveningExceptionOf(finding, { acknowledgements, endings }, ZONE);
	return covering ? "covered" : ended ? "ended" : "open";
};
const FIRST = acknowledged("2027-02-10T10:00", "2027-02-01");

describe("the evening exception", () => {
	it("covers the finding it was acknowledged for", () => {
		expect(judge([])).toBe("open");
		expect(judge([FIRST])).toBe("covered");
		expect(judge([{ ...FIRST, inputFingerprint: "v1:other" }])).toBe("open");
		expect(judge([{ ...FIRST, subjectKey: "shift:b" }])).toBe("open");
	});

	it("ends with a decision recorded after it", () => {
		expect(judge([FIRST], [ended("2027-02-20T09:00")])).toBe("ended");
	});

	it("ends with one recorded the moment it was acknowledged, or the day its application came in", () => {
		expect(judge([FIRST], [ended("2027-02-10T10:00")])).toBe("ended");
		expect(
			judge([acknowledged("2027-02-20T08:00", "2027-02-20")], [ended("2027-02-20T09:00")]),
		).toBe("ended");
	});

	it("is not given again for the application decided on", () => {
		expect(
			judge([acknowledged("2027-02-21T10:00", "2027-02-01")], [ended("2027-02-20T09:00")]),
		).toBe("ended");
	});

	it("is not given again for an application received the day of the decision, in the local zone", () => {
		const sameDay = acknowledged("2027-02-21T10:00", "2027-02-20");
		expect(judge([sameDay], [ended("2027-02-20T09:00")])).toBe("ended");
		// Still 19 February in UTC.
		expect(judge([sameDay], [ended("2027-02-20T00:30")])).toBe("ended");
		expect(judge([sameDay], [ended("2027-02-19T23:59")])).toBe("covered");
	});

	it("is given anew for an application received after the day of the decision", () => {
		const later = acknowledged("2027-02-21T10:00", "2027-02-21");
		expect(judge([later, FIRST], [ended("2027-02-20T09:00")])).toBe("covered");
		expect(judge([later, FIRST], [ended("2027-02-20T09:00"), ended("2027-02-25T09:00")])).toBe(
			"ended",
		);
	});

	it("keeps work done before the decision documented, and none of that still to be done", () => {
		expect(judge([FIRST], [ended("2027-03-04T21:30")])).toBe("covered");
		expect(judge([FIRST], [ended("2027-03-04T21:29")])).toBe("ended");
	});

	it("applies again to work after a decision is withdrawn", () => {
		expect(judge([FIRST], [ended("2027-02-20T09:00", "2027-03-01T09:00")])).toBe("covered");
		expect(judge([FIRST], [ended("2027-02-20T09:00", "2027-03-04T20:00")])).toBe("covered");
		expect(judge([FIRST], [ended("2027-02-20T09:00", "2027-03-04T20:01")])).toBe("ended");
	});

	it("covers nothing while the application's day is unknown and a decision is in force", () => {
		expect(
			judge([acknowledged("2027-02-21T10:00", "", { metadata: {} })], [ended("2027-02-20T09:00")]),
		).toBe("ended");
	});
});
