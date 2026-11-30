import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { type WillingnessEvent, willingSpans } from "./willingness";

const at = (value: string) => Temporal.Instant.from(value);

/** Events in recording order: `D`eclaration or `R`evocation with its effective instant. */
const events = (...entries: [kind: "D" | "R", effectiveAt: string][]): WillingnessEvent[] =>
	entries.map(([kind, effectiveAt], index) => ({
		sequence: index + 1,
		eventKind: kind === "D" ? "declaration" : "revocation",
		effectiveAt: at(effectiveAt),
	}));

const spans = (...entries: [kind: "D" | "R", effectiveAt: string][]) =>
	willingSpans(events(...entries)).map((span) => [
		span.start.toString(),
		span.end?.toString() ?? null,
	]);

const [MON, TUE, WED, THU] = [1, 2, 3, 4].map((day) => `2027-03-0${day}T08:00:00Z`);

describe("willingness", () => {
	it("does not exist without a declaration", () => {
		expect(spans()).toEqual([]);
		expect(spans(["R", MON])).toEqual([]);
	});

	it("starts at the declaration's effective instant and has no end of its own", () => {
		expect(spans(["D", MON])).toEqual([[MON, null]]);
	});

	it("ends at the revocation's effective instant and stays until then", () => {
		expect(spans(["D", MON], ["R", WED])).toEqual([[MON, WED]]);
	});

	it("starts again with a declaration after a revocation", () => {
		expect(spans(["D", MON], ["R", TUE], ["D", THU])).toEqual([
			[MON, TUE],
			[THU, null],
		]);
	});

	it("is not revived by a declaration recorded before the revocation that takes effect after it", () => {
		expect(spans(["D", WED], ["R", TUE])).toEqual([]);
	});

	it("is not revived by a late-recorded declaration effective before the revocation", () => {
		expect(spans(["D", MON], ["R", WED], ["D", TUE])).toEqual([[MON, WED]]);
	});

	it("starts again with a declaration at the revocation's own instant, recorded after it", () => {
		expect(spans(["D", MON], ["R", TUE], ["D", TUE])).toEqual([[MON, null]]);
	});

	it("ends at the earlier of two revocations", () => {
		expect(spans(["D", MON], ["R", THU], ["R", TUE])).toEqual([[MON, TUE]]);
	});

	it("ends at a revocation already announced for later, whatever was declared before it", () => {
		expect(spans(["D", MON], ["R", TUE], ["R", THU], ["D", WED])).toEqual([
			[MON, TUE],
			[WED, THU],
		]);
	});
});
