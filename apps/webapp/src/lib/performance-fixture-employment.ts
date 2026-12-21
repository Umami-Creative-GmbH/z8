import { Temporal } from "temporal-polyfill";

/**
 * Start of a synthetic employee's employment terms in the performance fixture: the stored
 * instant and its canonical calendar date in the organization's zone (migration 0323 made
 * `valid_from_date` the required interval start).
 */
export function fixtureEmploymentStart(startedAt: string, timeZone: string) {
	const instant = Temporal.Instant.from(startedAt);
	return {
		validFrom: instant.toString(),
		validFromDate: instant.toZonedDateTimeISO(timeZone).toPlainDate().toString(),
	};
}
