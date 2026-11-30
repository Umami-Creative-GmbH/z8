/**
 * The rest beside a replacement day (§ 11 Abs. 4 ArbZG, #2126), pure: whether a worked Sunday or
 * Werktag holiday can have a replacement day with the uninterrupted § 5 rest directly before or after
 * it.
 *
 * Nobody designates replacement days in Z8, and which of several free days a worked day is matched to
 * (`replacement.ts`) is arbitrary, so adjacency never depends on that match. It is judged over every way
 * to replace the same worked days, as many as can be: of those, the ones that give as many worked days
 * as possible a day with adjacent rest, and the ones whose window ends first before the others
 * (`rest-allocation.ts`). A worked day that is replaced but has none there is the finding.
 *
 * A side of a day **holds the rest** when the nearest work on it lies at least the § 5 length away and
 * a roster covers every part of that length still ahead. Work nearer than that breaks it, whatever else
 * is known. Otherwise it is open: a day that could have rest on an open side only, or is itself
 * unknown, counts as an unknown day, and a worked day matched only with those is provisional.
 */
import { comparePlainDates, type PlainDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { dateOf, epochDayOf, type RestSide, type SundayRestDays } from "./days";
import { once } from "./once";
import {
	judgeReplacementDays,
	type ReplacementDayFacts,
	type ReplacementJudgement,
	type ReplacementObligation,
} from "./replacement";
import {
	NO_REPLACEMENT,
	type RestAllocation,
	type RestOutcome,
	type RestWindow,
	restAllocations,
	WITH_REST,
	WITHOUT_REST,
} from "./rest-allocation";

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
	/**
	 * Whether it has a replacement day with adjacent rest: yes, no, or only if undecided days allow. Like
	 * `evidence` worked out when asked for: whether it is settled and certain is known without.
	 */
	readonly outcome: RestOutcome;
	/** Whether the outcome and the evidence hold whatever was worked on days not read. */
	readonly outcomeSettled: boolean;
	/** Where they do not: whether days before or after those read can change them. */
	readonly unread: RestAllocation["unread"];
	/** Whether it is adjacent under any shorter rest too. */
	readonly certain: boolean;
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

/** Whether a listed day has the rest on either side, or could have it on one no roster covers yet. */
export function couldHaveAdjacentRest(day: ReplacementRestDay): boolean {
	return hasAdjacentRest(day) || day.before === null || day.after === null;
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
 * as for `judgeReplacementDays`, and `replaced` what it judged of them, null for one not asked about: the
 * rest of that one, and of one that is not replaced, says nothing. `requiredOn` is the § 5 rest in minutes that applies on a day, null when
 * none does: nothing is needed beside it then.
 *
 * `unreadAfter` says the same of the days from `day` on. A worked day whose window ends later takes no
 * day of those before it, but it may need the day with rest of one of them to be replaced at all. Its
 * `obligations` are those whose window reaches a day before `day` and does not end there: the ones given
 * to nobody else, worked or on a day not read.
 */
export function judgeReplacementRest(
	input: Parameters<typeof judgeReplacementDays>[0] &
		Pick<SundayRestDays, "restBeside" | "firstWithoutRoster"> & {
			readonly replaced: readonly (ReplacementJudgement | null)[];
			readonly requiredOn: (day: PlainDate) => number | null;
			readonly unreadAfter?: Parameters<typeof judgeReplacementDays>[0]["unreadBefore"];
		},
): ReplacementRestJudgement[] {
	const { dayOn, restBeside, requiredOn, unreadBefore, unreadAfter } = input;
	const sidesOn = (day: PlainDate, requiredMinutes: number) => {
		const rest = restBeside(day);
		return {
			before: sideHolds(rest.before, requiredMinutes),
			after: sideHolds(rest.after, requiredMinutes),
		};
	};
	/** What `day` may turn out to be for a worked day (`rest-allocation.ts`). */
	const possibilitiesOf = (day: PlainDate): number => {
		const facts = dayOn(day);
		if (!facts || !couldReplace(day, facts)) return NO_REPLACEMENT;
		const atAll = facts.status === "unknown" ? NO_REPLACEMENT : 0;
		const required = requiredOn(day);
		if (required === null) return atAll | WITH_REST;
		const { before, after } = sidesOn(day, required);
		if (before === "holds" || after === "holds") return atAll | WITH_REST;
		if (before === "short" && after === "short") return atAll | WITHOUT_REST;
		return atAll | WITH_REST | WITHOUT_REST;
	};
	// Each day is worked out once.
	const known = new Map<number, number>();
	const possibilities = (epochDay: number, day: () => PlainDate): number => {
		let found = known.get(epochDay);
		if (found === undefined) {
			found = possibilitiesOf(day());
			known.set(epochDay, found);
		}
		return found;
	};

	// The matching over the days with rest alone.
	const simple = judgeReplacementDays({
		obligations: input.obligations,
		unreadBefore,
		dayOn: (day) => {
			const found = possibilities(epochDayOf(day), () => day);
			return {
				status: found === WITH_REST ? "free" : found & WITH_REST ? "unknown" : "worked",
				publicHoliday: false,
				absent: false,
				employed: true,
			};
		},
	});

	const windowOf = (
		{ worked, windowDays }: Pick<ReplacementObligation, "worked" | "windowDays">,
		index: number,
		given: boolean,
	): RestWindow => {
		const day = epochDayOf(worked);
		return { index, start: day - (windowDays - 1), last: day + (windowDays - 1), given };
	};
	const given = input.obligations.map((obligation, index) => windowOf(obligation, index, true));
	const read = {
		start: unreadBefore ? epochDayOf(unreadBefore.day) : Number.NEGATIVE_INFINITY,
		endExclusive: unreadAfter ? epochDayOf(unreadAfter.day) : Number.POSITIVE_INFINITY,
	};
	const reachesRead = ({ start, last }: RestWindow) =>
		last >= read.start && start < read.endExclusive;
	const unread = [...(unreadBefore?.obligations ?? []), ...(unreadAfter?.obligations ?? [])]
		.map((obligation, position) => windowOf(obligation, given.length + position, false))
		.filter(reachesRead);
	const possibilitiesOn = (epochDay: number) => possibilities(epochDay, () => dateOf(epochDay));
	const simpleOutcome = (index: number, outcomeSettled: boolean) => ({
		outcome: REST_OUTCOME[(simple[index] as ReplacementJudgement).outcome],
		settled: outcomeSettled,
	});
	const allocated = restAllocations({
		windows: [...given, ...unread],
		possibilitiesOn,
		read,
		simple: (index) => simpleOutcome(index, (simple[index] as ReplacementJudgement).outcomeSettled),
	});
	// As if nothing was worked on the days not read, where nothing more is left to read.
	let readAlone: typeof allocated | undefined;
	const allocatedOfRead = (index: number) => {
		readAlone ??= restAllocations({
			windows: given,
			possibilitiesOn: (epochDay) =>
				epochDay >= read.start && epochDay < read.endExclusive
					? possibilitiesOn(epochDay)
					: NO_REPLACEMENT,
			read: { start: Number.NEGATIVE_INFINITY, endExclusive: Number.POSITIVE_INFINITY },
			simple: (each) => simpleOutcome(each, true),
		});
		return readAlone(index);
	};

	/** The first day without a roster that leaves open whether `day` is free with rest. */
	const firstWithoutRoster = (day: PlainDate): PlainDate => {
		const required = requiredOn(day);
		const sides = required === null ? null : sidesOn(day, required);
		return (
			input.firstWithoutRoster(day, {
				before: sides?.before === "unknown" ? (required ?? 0) : 0,
				after: sides?.after === "unknown" ? (required ?? 0) : 0,
			}) ?? day
		);
	};
	const evidenceOf = (
		allocation: ReturnType<RestAllocation["judged"]>,
		matched: ReplacementJudgement,
	): ReplacementJudgement["evidence"] => {
		if (allocation.outcome !== "provisional") return matched.window;
		const { undecided } = allocation;
		const from = undecided ? dateOf(undecided.knownFrom).toString() : matched.evidence.start;
		const endExclusive = firstWithoutRoster(
			undecided ? dateOf(undecided.first) : parsePlainDate(matched.evidence.endExclusive),
		).toString();
		return { start: from < endExclusive ? from : endExclusive, endExclusive };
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
	return input.obligations.map((obligation, index) => {
		const matched = simple[index] as ReplacementJudgement;
		const common = { ...obligation, days: () => daysOf(matched) };
		if (input.replaced[index]?.outcome !== "replaced") {
			return {
				...common,
				outcome: REST_OUTCOME[matched.outcome],
				get outcomeSettled() {
					return matched.outcomeSettled;
				},
				get unread() {
					return { before: !matched.outcomeSettled, after: false };
				},
				certain: false,
				get evidence() {
					return matched.evidence;
				},
			};
		}
		const allocation = allocated(index);
		const { unread: needed, certain } = allocation;
		const outcomeSettled = !needed.before && !needed.after;
		const judged = once(() => (outcomeSettled ? allocation : allocatedOfRead(index)).judged());
		return {
			...common,
			get outcome() {
				return judged().outcome;
			},
			outcomeSettled,
			unread: needed,
			certain,
			get evidence() {
				return evidenceOf(judged(), matched);
			},
		};
	});
}

/** A worked day's match among the days with rest, as its rest. */
const REST_OUTCOME = {
	replaced: "adjacent",
	provisional: "provisional",
	missing: "insufficient",
} as const satisfies Record<ReplacementJudgement["outcome"], RestOutcome>;
