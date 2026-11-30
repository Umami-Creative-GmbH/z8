/* @vitest-environment jsdom */

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "@/test/render-with-translations";
import { AdditionalLeaveExplanation } from "./additional-leave-explanation";

describe("AdditionalLeaveExplanation", () => {
	it("shows the § 208 days the balance includes", () => {
		render(<AdditionalLeaveExplanation additionalLeave={{ days: 5, rule: "status_all_year" }} />);

		expect(screen.getByText("Additional leave (§ 208 SGB IX): 5 days included")).toBeTruthy();
	});

	it("keeps a fully offset line and names the days already granted (#2140)", () => {
		render(
			<AdditionalLeaveExplanation
				additionalLeave={{ days: 0, rule: "status_all_year", alreadyGrantedDays: 5 }}
			/>,
		);

		expect(
			screen.getByText(
				"Additional leave (§ 208 SGB IX): 0 days included; 5 days of it are already part of your allowance or adjustments",
			),
		).toBeTruthy();
	});
});
