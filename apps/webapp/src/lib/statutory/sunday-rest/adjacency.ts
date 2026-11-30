/**
 * The rest beside a replacement day (§ 11 Abs. 4 ArbZG, #2126), pure: whether a worked Sunday or
 * Werktag holiday can have a replacement day with the uninterrupted § 5 rest directly before or after
 * it.
 *
 * Nobody designates replacement days in Z8, and which of several free days a worked day is matched to
 * (`replacement.ts`) is arbitrary, so adjacency never depends on that match. It is the same matching
 * over the same worked days and windows, run over the free days **with adjacent rest** alone: a worked
 * day matched there can be given a replacement day with rest, and as many worked days are as possible,
 * each with a day of its own. Fewer days never match more worked days, so whoever has a day
 * there has a replacement day; one that is replaced but has none there is the finding.
 *
 * A side of a day **holds the rest** when the nearest work on it lies at least the § 5 length away and
 * a roster covers every part of that length still ahead. Work nearer than that breaks it, whatever else
 * is known. Otherwise it is open: a day that could have rest on an open side only, or is itself
 * unknown, counts as an unknown day, and a worked day matched only with those is provisional.
 */
import { comparePlainDates, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { RestSide, SundayRestDays } from "./days";
import {
	judgeReplacementDays,
	type ReplacementDayFacts,
	type ReplacementJudgement,
	type ReplacementObligation,
} from "./replacement";

/**
 * Whether a worked day can have a replacement day with adjacent rest: yes, no, or only if days
 * without a roster turn out that way.
 */
export type ReplacementRestOutcome = "adjacent" | "provisional" | "insufficient";

/** A free day that could replace a worked day, with the rest beside it. */
export interface ReplacementRestDay {
	/** `YYYY-MM-DD`. */
	readonly date: string;
	/** The § 5 rest that applies on it, in minutes. */
	readonly requiredMinutes: number;
	readonly before: ReplacementRestMinutes;
	readonly after: ReplacementRestMinutes;
}

/**
 * Whole minutes of rest on a side, at most the minutes it needs; `running` while a clock-in still
 * running keeps it short (its end moves with now); null while days without a roster leave it open.
 */
export type ReplacementRestMinutes = number | "running" | null;

export interface ReplacementRestJudgement extends ReplacementObligation {
	readonly outcome: ReplacementRestOutcome;
	/** Whether the outcome and the evidence hold whatever was worked on days not read. */
	readonly outcomeSettled: boolean;
	/** The dates `[start, endExclusive)` the judgement knows, as a replacement judgement's. */
	readonly evidence: ReplacementJudgement["evidence"];
	/**
	 * Every free day of its window that could replace it, in order, whether or not another worked day
	 * takes it, and the days without a roster that have no rest even when free. Outside the days read
	 * nothing is listed.
	 */
	readonly days: () => readonly ReplacementRestDay[];
}

const MILLISECONDS_PER_MINUTE = 60_000;

/** Whether a side holds a rest of `requiredMinutes`, is too short for it, or is not known yet. */
function sideHolds(side: RestSide, requiredMinutes: number): "holds" | "short" | "unknown" {
	const required = requiredMinutes * MILLISECONDS_PER_MINUTE;
	if (side.milliseconds !== null && side.milliseconds < required) return "short";
	return side.knownMilliseconds !== null && side.knownMilliseconds < required ? "unknown" : "holds";
}

function sideMinutes(side: RestSide, requiredMinutes: number): ReplacementRestMinutes {
	switch (sideHolds(side, requiredMinutes)) {
		case "holds":
			return requiredMinutes;
		case "unknown":
			return null;
		case "short":
			return side.open ? "running" : Math.floor((side.milliseconds ?? 0) / MILLISECONDS_PER_MINUTE);
	}
}

/** Whether a listed day has the rest on either side: another worked day takes it. */
export function hasAdjacentRest(day: ReplacementRestDay): boolean {
	return day.before === day.requiredMinutes || day.after === day.requiredMinutes;
}

/** Whether a day may replace a worked day at all, as far as it is known. */
export function couldReplace(day: PlainDate, facts: ReplacementDayFacts | null): boolean {
	return (
		facts !== null &&
		day.dayOfWeek !== 7 &&
		facts.status !== "worked" &&
		!facts.publicHoliday &&
		!facts.absent &&
		facts.employed
	);
}

/**
 * The rest judgement of each obligation, in the order given; `obligations`, `dayOn` and `unreadBefore`
 * as for `judgeReplacementDays`. `requiredOn` is the § 5 rest in minutes that applies on a day, null
 * when none does.
 */
export function judgeReplacementRest(
	input: Parameters<typeof judgeReplacementDays>[0] &
		Pick<SundayRestDays, "restBeside" | "isWithoutRoster"> & {
			readonly requiredOn: (day: PlainDate) => number | null;
		},
): ReplacementRestJudgement[] {
	const { dayOn, restBeside, requiredOn } = input;
	const sidesOn = (day: PlainDate, requiredMinutes: number) => {
		const rest = restBeside(day);
		return {
			before: sideHolds(rest.before, requiredMinutes),
			after: sideHolds(rest.after, requiredMinutes),
		};
	};
	const judged = judgeReplacementDays({
		obligations: input.obligations,
		unreadBefore: input.unreadBefore,
		dayOn: (day) => {
			const facts = dayOn(day);
			if (!facts || !couldReplace(day, facts)) return facts;
			const required = requiredOn(day);
			if (required === null) return facts;
			const { before, after } = sidesOn(day, required);
			if (before === "holds" || after === "holds") return facts;
			const status = before === "unknown" || after === "unknown" ? "unknown" : "worked";
			return { ...facts, status };
		},
	});

	/** The first day without a roster that leaves open whether `day` is free with rest. */
	const firstWithoutRoster = (day: PlainDate): PlainDate => {
		const required = requiredOn(day);
		const sides = required === null ? null : sidesOn(day, required);
		const missing = [
			...(sides?.before === "unknown" ? [-1, -2] : []),
			0,
			...(sides?.after === "unknown" ? [1, 2] : []),
		]
			.map((days) => day.add({ days }))
			.filter(input.isWithoutRoster);
		return missing.sort(comparePlainDates)[0] ?? day;
	};
	const evidenceOf = ({ evidence, outcome }: ReplacementJudgement) => {
		if (outcome !== "provisional") return evidence;
		const endExclusive = firstWithoutRoster(parsePlainDate(evidence.endExclusive)).toString();
		return {
			start: evidence.start < endExclusive ? evidence.start : endExclusive,
			endExclusive,
		};
	};
	const daysOf = ({ window }: ReplacementJudgement): ReplacementRestDay[] => {
		const days: ReplacementRestDay[] = [];
		const end = parsePlainDate(window.endExclusive);
		for (
			let day = parsePlainDate(window.start);
			comparePlainDates(day, end) < 0;
			day = day.add({ days: 1 })
		) {
			const facts = dayOn(day);
			if (!facts || !couldReplace(day, facts)) continue;
			const requiredMinutes = requiredOn(day);
			if (requiredMinutes === null) continue;
			const rest = restBeside(day);
			if (
				facts.status === "unknown" &&
				(sideHolds(rest.before, requiredMinutes) !== "short" ||
					sideHolds(rest.after, requiredMinutes) !== "short")
			) {
				continue;
			}
			days.push({
				date: day.toString(),
				requiredMinutes,
				before: sideMinutes(rest.before, requiredMinutes),
				after: sideMinutes(rest.after, requiredMinutes),
			});
		}
		return days;
	};
	return judged.map((judgement, index) => ({
		...(input.obligations[index] as ReplacementObligation),
		outcome:
			judgement.outcome === "replaced"
				? "adjacent"
				: judgement.outcome === "provisional"
					? "provisional"
					: "insufficient",
		outcomeSettled: judgement.outcomeSettled,
		evidence: evidenceOf(judgement),
		days: () => daysOf(judgement),
	}));
}
