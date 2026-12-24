/* @vitest-environment jsdom */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "./card";

afterEach(cleanup);

describe("Card", () => {
	it("leaves the default card unchanged", () => {
		const { container } = render(<Card>Body</Card>);

		expect(container.innerHTML).toBe(
			'<div class="flex min-w-0 flex-col gap-6 rounded-xl border bg-card py-6 text-card-foreground shadow-sm" data-slot="card">Body</div>',
		);
	});

	it.each([
		{
			name: "direct children",
			body: (
				<>
					<CardContent>Fields</CardContent>
					<CardFooter>Save</CardFooter>
				</>
			),
		},
		{
			name: "a form around content and footer",
			body: (
				<form className="space-y-6">
					<CardContent>Fields</CardContent>
					<CardFooter>Save</CardFooter>
				</form>
			),
		},
	])("reads title, help, content, footer in a split card with $name", ({ body }) => {
		const { container } = render(
			<Card layout="split">
				<CardHeader>
					<CardTitle>Working hours</CardTitle>
					<CardDescription>Applies to new employees</CardDescription>
				</CardHeader>
				{body}
			</Card>,
		);

		const card = container.firstElementChild;
		expect(card?.getAttribute("data-layout")).toBe("split");
		expect(card?.classList.contains("*:max-w-4xl")).toBe(true);
		expect(card?.hasAttribute("layout")).toBe(false);
		expect(card?.textContent).toBe("Working hoursApplies to new employeesFieldsSave");
	});
});
