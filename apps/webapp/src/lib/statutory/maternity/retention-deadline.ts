/**
 * How long an employee's maternity protection data is kept (#2122, spec #2058; § 27 Abs. 5 MuSchG is the
 * minimum): until two years after the later of the last record's end date and the last substantive
 * change. `retention.ts` reads the facts and erases.
 */
import {
	type Instant,
	laterPlainDate,
	type PlainDate,
	parsePlainDate,
	plainDateAt,
} from "@/lib/datetime/temporal-core";

const RETENTION_YEARS = 2;

/** What an employee's deadline depends on: nothing that a read or a recomputation touches. */
export interface MaternityRetentionFacts {
	/** The last day (`YYYY-MM-DD`) of her protection records in force; null: all are voided. */
	readonly lastEndsOn: string | null;
	/** When anything of hers was last recorded, voided, ended or withdrawn. */
	readonly lastChangeAt: Instant;
}

/**
 * The instant from which the data is erased. The two years run from the end of the last day, in the
 * organization's calendar, so the whole anniversary day is kept: what ended on 10 May 2024 is kept on
 * 10 May 2026. Two years after 29 February end with 28 February.
 */
export function maternityRetentionEndsAt(
	facts: MaternityRetentionFacts,
	timezone: string,
): Instant {
	const changedOn = plainDateAt(facts.lastChangeAt, timezone);
	const lastDay: PlainDate =
		facts.lastEndsOn === null
			? changedOn
			: laterPlainDate(parsePlainDate(facts.lastEndsOn), changedOn);
	return lastDay
		.add({ years: RETENTION_YEARS }, { overflow: "constrain" })
		.add({ days: 1 })
		.toZonedDateTime(timezone)
		.toInstant();
}
