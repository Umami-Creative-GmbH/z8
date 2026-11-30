/**
 * Willingness to work in a waivable work-ban period (#2116, § 3 Abs. 1 Satz 1 and Abs. 5 MuSchG).
 * Pure: the employee is willing at an instant when a declaration has taken effect by then and no
 * revocation ended it. A revocation ends every declaration that took effect before it, and every
 * declaration recorded before it, so one entered for later, or entered late, never brings back what
 * she revoked; only a declaration recorded afterwards and effective from then on does. It leaves the
 * time before its effective instant as it was.
 */
import { compareInstants, type Instant, laterInstant } from "@/lib/datetime/temporal-core";
import type { MaternityWillingnessEventKind } from "./protection-record-kinds";

/** A declaration or revocation for one work-ban period. */
export interface WillingnessEvent {
	/** Recording order. */
	readonly sequence: number;
	readonly eventKind: MaternityWillingnessEventKind;
	readonly effectiveAt: Instant;
}

/** She is willing from `start` until `end` (exclusive); null: until further notice. */
export interface WillingSpan {
	readonly start: Instant;
	readonly end: Instant | null;
}

/** When a declaration ends, or null while nothing revokes it. */
function endOf(
	declaration: WillingnessEvent,
	revocations: readonly WillingnessEvent[],
): Instant | null {
	const ends = revocations.flatMap((revocation) => {
		const recordedLater = revocation.sequence > declaration.sequence;
		const effectiveLater = compareInstants(revocation.effectiveAt, declaration.effectiveAt) > 0;
		if (!recordedLater && !effectiveLater) return [];
		return [laterInstant(revocation.effectiveAt, declaration.effectiveAt)];
	});
	return ends.sort(compareInstants)[0] ?? null;
}

/** The spans in which the employee is willing, in order and disjoint. */
export function willingSpans(events: readonly WillingnessEvent[]): WillingSpan[] {
	const revocations = events.filter((event) => event.eventKind === "revocation");
	const declared = events
		.filter((event) => event.eventKind === "declaration")
		.map((event) => ({ start: event.effectiveAt, end: endOf(event, revocations) }))
		.filter((span) => span.end === null || compareInstants(span.end, span.start) > 0)
		.sort((a, b) => compareInstants(a.start, b.start));
	const merged: WillingSpan[] = [];
	for (const span of declared) {
		const last = merged.at(-1);
		if (!last || (last.end !== null && compareInstants(span.start, last.end) > 0)) {
			merged.push(span);
			continue;
		}
		merged[merged.length - 1] = {
			start: last.start,
			end: last.end === null || span.end === null ? null : laterInstant(last.end, span.end),
		};
	}
	return merged;
}

/** The parts of `spans` inside `[start, end)`. */
export function willingSpansWithin(
	spans: readonly WillingSpan[],
	range: { readonly start: Instant; readonly end: Instant },
): { readonly start: Instant; readonly end: Instant }[] {
	return spans.flatMap((span) => {
		const start = laterInstant(span.start, range.start);
		const end =
			span.end !== null && compareInstants(span.end, range.end) < 0 ? span.end : range.end;
		return compareInstants(end, start) > 0 ? [{ start, end }] : [];
	});
}
