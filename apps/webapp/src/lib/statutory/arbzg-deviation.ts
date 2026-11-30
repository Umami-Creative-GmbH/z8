/**
 * The § 7 ArbZG averaging deviation (#2130): the agreement and the averaging windows an
 * organization statutory preference sets, with their bounds. Pure, so client components can use it.
 */

/** Longest agreement reference stored. */
export const ARBZG_DEVIATION_REFERENCE_MAX_LENGTH = 500;
/** § 7 deviation windows are whole weeks from 1 through 52. */
export const ARBZG_DEVIATION_MIN_WEEKS = 1;
export const ARBZG_DEVIATION_MAX_WEEKS = 52;

/**
 * A § 7 Abs. 1 Nr. 1 b / Abs. 2 ArbZG deviation (#2130): a collective or works agreement that sets
 * other averaging windows than § 3 (24 weeks) and § 6 Abs. 2 (4 weeks for night workers).
 */
export interface ArbzgAveragingDeviation {
	/** The collective or works agreement and its enabling clause, e.g. "MTV Metall NRW, § 3 Nr. 2". */
	readonly agreementReference: string;
	/** Whole weeks, 1..52: the standard rule and the night-worker fallback to it. */
	readonly standardWindowWeeks: number;
	/** Whole weeks, 1..52: night workers whose window holds night work. */
	readonly nightWorkerWindowWeeks: number;
}

/** Whether `weeks` is a valid § 7 deviation window length. */
export function isArbzgDeviationWindowWeeks(weeks: number): boolean {
	return (
		Number.isInteger(weeks) &&
		weeks >= ARBZG_DEVIATION_MIN_WEEKS &&
		weeks <= ARBZG_DEVIATION_MAX_WEEKS
	);
}
