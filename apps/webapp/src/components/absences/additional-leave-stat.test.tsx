/* @vitest-environment jsdom */

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "@/test/render-with-translations";
import { AdditionalLeaveStat } from "./additional-leave-stat";

describe("AdditionalLeaveStat", () => {
	it("shows positive additional leave as a green plus", () => {
		render(<AdditionalLeaveStat additionalLeave={{ days: 5, rule: "status_all_year" }} />);

		const value = screen.getByText("+5");
		expect(value.className).toContain("text-success");
	});

	it("mutes a fully offset line and notes the days already granted (#2140)", () => {
		render(
			<AdditionalLeaveStat
				additionalLeave={{ days: 0, rule: "status_all_year", alreadyGrantedDays: 5 }}
			/>,
		);

		const value = screen.getByText("0");
		expect(value.className).toContain("text-muted-foreground");
		expect(value.className).not.toContain("text-success");
		expect(screen.queryByText("+0")).toBeNull();
		expect(
			screen.getByText("5 days already included in the allowance or adjustments"),
		).toBeTruthy();
	});

	it("notes that part is included without an amount for a viewer without the permission", () => {
		render(
			<AdditionalLeaveStat
				additionalLeave={{ days: 2, rule: "status_all_year", partlyAlreadyGranted: true }}
			/>,
		);

		expect(
			screen.getByText("Part of it is already included in the allowance or adjustments"),
		).toBeTruthy();
	});
});
