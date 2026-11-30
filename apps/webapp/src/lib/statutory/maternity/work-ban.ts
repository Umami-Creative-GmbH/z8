/**
 * Maternity work-ban periods (#2115, #2116, spec #2058): no work may be planned in them, unless the
 * period is waivable and the employee is willing while the work is done (`willingness.ts`).
 * Pure: judges planned and recorded work against the active work-ban periods of one employee.
 *
 * A period covers its first to its last day (both inclusive) in the organization's calendar zone,
 * so its edges are local midnights: a night shift into its first day, or out of its last, has only
 * its minutes inside the period judged. Minutes are real elapsed minutes, so a DST change counts
 * the hour that was actually worked.
 *
 * Every planned shift with work inside a period is a critical finding that blocks publication and
 * cannot be acknowledged: no exception lifts a ban, and only willingness a waivable one. Recorded work in a period is a
 * finding too (the clock-out warning and the review domain show it) but never blocks anything.
 * Findings carry MuSchG detail for org admins; every other reader gets the neutral work-restriction
 * projection (`work-restriction.ts`).
 */
import { localDayRange } from "@/lib/datetime/temporal-boundaries";
import { type Instant, plainDateAt } from "@/lib/datetime/temporal-core";
import { type StatutoryFinding, statutoryFindingId } from "../finding";
import { statutoryInputFingerprint } from "../fingerprint";
import type { MaternityWorkBanKind } from "./protection-record-kinds";
import { type WillingSpan, willingSpansWithin } from "./willingness";

export const MATERNITY_WORK_BAN_KIND = "muschg_work_ban";
export type MaternityFindingKind = typeof MATERNITY_WORK_BAN_KIND;

/** An active work-ban period, as the monitor reads it (no dates beyond its own). */
export interface WorkBanPeriod {
	readonly id: string;
	readonly banKind: MaternityWorkBanKind;
	/** First and last day, `YYYY-MM-DD`, both inclusive. */
	readonly startsOn: string;
	readonly endsOn: string;
	/** When the employee is willing to work in it; a mandatory period ignores it. */
	readonly willing?: readonly WillingSpan[];
}

/** A stretch of planned (a shift, a Staffing proposal) or recorded work. */
export interface WorkBanInterval {
	/** `shift:<id>`, `proposed:<…>` or `work:<id>`: neutral, it names no rule. */
	readonly subjectKey: string;
	readonly start: Instant;
	readonly end: Instant;
	/** Planned work blocks publication; recorded work only warns. */
	readonly planned: boolean;
}

const LEGAL_REFERENCE: Record<MaternityWorkBanKind, string> = {
	mandatory: "§ 3 Abs. 2, § 16 MuSchG",
	waivable: "§ 3 Abs. 1, 5 MuSchG",
};

const MILLISECONDS_PER_MINUTE = 60_000;

/** The instants a period covers: from its first day's to the day after its last day's midnight. */
export function periodSpan(
	period: Pick<WorkBanPeriod, "startsOn" | "endsOn">,
	timezone: string,
): { readonly start: Instant; readonly end: Instant } {
	return {
		start: localDayRange(period.startsOn, timezone).start,
		end: localDayRange(period.endsOn, timezone).endExclusive,
	};
}

/** When a period bans work: all of it, less the time she is willing when it is waivable. */
function bannedSpans(period: WorkBanPeriod, timezone: string) {
	const span = periodSpan(period, timezone);
	if (period.banKind === "mandatory") return [span];
	const banned: { start: Instant; end: Instant }[] = [];
	let from = span.start;
	for (const willing of willingSpansWithin(period.willing ?? [], span)) {
		banned.push({ start: from, end: willing.start });
		from = willing.end;
	}
	banned.push({ start: from, end: span.end });
	return banned;
}

/** Milliseconds of `interval` inside any of `spans`, overlapping spans counted once. */
function overlapMilliseconds(
	interval: { readonly start: Instant; readonly end: Instant },
	spans: readonly { readonly start: Instant; readonly end: Instant }[],
): number {
	const from = interval.start.epochMilliseconds;
	const until = interval.end.epochMilliseconds;
	const pieces = spans
		.map((span) => ({
			start: Math.max(from, span.start.epochMilliseconds),
			end: Math.min(until, span.end.epochMilliseconds),
		}))
		.filter((piece) => piece.end > piece.start)
		.sort((a, b) => a.start - b.start);
	let total = 0;
	let reach = Number.NEGATIVE_INFINITY;
	for (const piece of pieces) {
		const start = Math.max(piece.start, reach);
		if (piece.end > start) total += piece.end - start;
		reach = Math.max(reach, piece.end);
	}
	return total;
}

/** The local days `[start, endExclusive)` the work touches. */
function workDays(interval: WorkBanInterval, timezone: string) {
	const first = plainDateAt(interval.start, timezone);
	// Work ending exactly at midnight does not touch the next day.
	const last = plainDateAt(interval.end.subtract({ nanoseconds: 1 }), timezone);
	return { start: first.toString(), endExclusive: last.add({ days: 1 }).toString() };
}

export function workBanFindingsOf(input: {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly timezone: string;
	readonly bans: readonly WorkBanPeriod[];
	readonly intervals: readonly WorkBanInterval[];
	/** Organization-local days judged, `[start, endExclusive)`: report work touching them. */
	readonly judged: { readonly start: string; readonly endExclusive: string };
}): StatutoryFinding<MaternityFindingKind>[] {
	if (input.bans.length === 0) return [];
	const findings: StatutoryFinding<MaternityFindingKind>[] = [];
	for (const interval of input.intervals) {
		if (interval.end.epochMilliseconds <= interval.start.epochMilliseconds) continue;
		const days = workDays(interval, input.timezone);
		if (days.endExclusive <= input.judged.start || days.start >= input.judged.endExclusive) {
			continue;
		}
		const touched = input.bans.filter(
			(ban) => overlapMilliseconds(interval, bannedSpans(ban, input.timezone)) > 0,
		);
		if (touched.length === 0) continue;
		const minutes = Math.ceil(
			overlapMilliseconds(
				interval,
				touched.flatMap((ban) => bannedSpans(ban, input.timezone)),
			) / MILLISECONDS_PER_MINUTE,
		);
		// A mandatory ban decides the reference when the work lies in both kinds.
		const banKind: MaternityWorkBanKind = touched.some((ban) => ban.banKind === "mandatory")
			? "mandatory"
			: "waivable";
		const records = touched.map((ban) => ban.id).sort();
		findings.push({
			id: statutoryFindingId(MATERNITY_WORK_BAN_KIND, input.employeeId, interval.subjectKey),
			organizationId: input.organizationId,
			employeeId: input.employeeId,
			domain: "maternity_protection",
			kind: MATERNITY_WORK_BAN_KIND,
			severity: "critical",
			subjectKey: interval.subjectKey,
			periodStart: days.start,
			periodEnd: days.endExclusive,
			legalReference: LEGAL_REFERENCE[banKind],
			summary: {
				tier: "exceeded",
				used: { unit: "minutes", value: minutes },
				limit: { unit: "minutes", value: 0 },
			},
			adminDetail: { facts: { banKind, protectionRecordIds: records.join(",") } },
			inputFingerprint: statutoryInputFingerprint({
				kind: MATERNITY_WORK_BAN_KIND,
				subjectKey: interval.subjectKey,
				start: interval.start.toString(),
				end: interval.end.toString(),
				records: touched
					.map((ban) => ({
						id: ban.id,
						banKind: ban.banKind,
						startsOn: ban.startsOn,
						endsOn: ban.endsOn,
						willing: (ban.banKind === "waivable" ? (ban.willing ?? []) : []).map((span) => [
							span.start.toString(),
							span.end?.toString() ?? null,
						]),
					}))
					.sort((a, b) => (a.id < b.id ? -1 : 1)),
			}),
			acknowledgementKind: null,
			blocksPublication: interval.planned,
			coveredMinutes: minutes,
		});
	}
	return findings;
}
