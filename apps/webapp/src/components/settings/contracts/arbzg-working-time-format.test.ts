import { describe, expect, it } from "vitest";
import { exactHoursAndMinutes } from "./arbzg-working-time-format";

describe("exactHoursAndMinutes", () => {
	it("shows a one-minute breach of a long window exactly", () => {
		expect(exactHoursAndMinutes(69_121, "en")).toBe("1,152 hr, 1 min");
		expect(exactHoursAndMinutes(69_120, "en")).toBe("1,152 hr");
	});

	it("shows a day one minute above eight hours and its excess", () => {
		expect(exactHoursAndMinutes(481, "en")).toBe("8 hr, 1 min");
		expect(exactHoursAndMinutes(1, "en")).toBe("1 min");
		expect(exactHoursAndMinutes(0, "en")).toBe("0 min");
	});

	it("follows the page language", () => {
		expect(exactHoursAndMinutes(69_121, "de")).toBe("1.152 Std., 1 Min.");
	});
});
