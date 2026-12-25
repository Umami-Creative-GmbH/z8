/* @vitest-environment jsdom */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReportColumns } from "./report-columns";

describe("ReportColumns", () => {
	it("reads expenses first, then the side column, then what follows", () => {
		const { container } = render(
			<ReportColumns side={<p>Totals</p>} after={<p>History</p>}>
				<p>Expenses</p>
			</ReportColumns>,
		);

		expect([...container.querySelectorAll("p")].map((node) => node.textContent)).toEqual([
			"Expenses",
			"Totals",
			"History",
		]);
	});
});
