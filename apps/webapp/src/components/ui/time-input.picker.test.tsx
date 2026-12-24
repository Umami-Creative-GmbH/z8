/* @vitest-environment jsdom */

import { act, screen, waitFor } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { expect, it, vi } from "vitest";
import { createTestTolgee, render } from "@/test/render-with-translations";
import { TimeInput } from "./time-input";

// time-input.test.tsx mocks the picker; this one checks that the real library keeps its AM/PM
// values when its labels are not AM and PM.
it("stores the right time from the real picker with Greek day periods", async () => {
	const handleChange = vi.fn();
	const tolgee = createTestTolgee("el");
	const { container } = render(
		<TolgeeProvider tolgee={tolgee}>
			<TimeInput aria-label="Start time" onChange={handleChange} timeFormat="12h" value="14:05" />
		</TolgeeProvider>,
	);
	const find = (selector: string) => {
		const element = container.querySelector<HTMLElement>(selector);
		if (!element) throw new Error(`No ${selector} in the picker`);
		return element;
	};

	act(() => screen.getByRole("button", { name: "Open time picker" }).click());
	await waitFor(() => expect(find(".tp-ui-pm").classList).toContain("active"));
	expect(find(".tp-ui-am").textContent).toBe("π.μ.");
	expect(find(".tp-ui-pm").textContent).toBe("μ.μ.");

	act(() => find(".tp-ui-am").click());
	act(() => find(".tp-ui-ok-btn").click());
	await waitFor(() => expect(handleChange).toHaveBeenCalledTimes(1));
	expect(handleChange.mock.calls[0]?.[0].target.value).toBe("02:05");
	expect(screen.getByRole("button", { name: "Switch to μ.μ." }).textContent).toBe("π.μ.");
});
