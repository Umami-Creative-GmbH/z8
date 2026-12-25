/* @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PayrollLoading } from "./payroll-loading";

const segment = vi.hoisted(() => ({ current: null as string | null }));

vi.mock("next/navigation", () => ({ useSelectedLayoutSegment: () => segment.current }));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

describe("PayrollLoading", () => {
	afterEach(cleanup);

	it.each([
		[null, "page-wide"],
		["work-balances", "page-standard"],
	])("has the width of the route it stands in for (segment %s)", (current, width) => {
		segment.current = current;
		render(<PayrollLoading />);

		expect(screen.getByRole("status").classList.contains(width)).toBe(true);
	});
});
