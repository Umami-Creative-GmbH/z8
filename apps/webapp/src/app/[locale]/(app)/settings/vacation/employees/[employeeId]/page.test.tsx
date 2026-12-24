/* @vitest-environment jsdom */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { use } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolveViewMock } = vi.hoisted(() => ({
	resolveViewMock: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

vi.mock("./page-access", () => ({
	resolveEmployeeVacationPageView: resolveViewMock,
}));

vi.mock("./severe-disability-page-client", () => ({
	SevereDisabilityPageClient: () => <div>Severe disability card only</div>,
}));

vi.mock("./employee-allowance-edit-page-client", () => ({
	EmployeeAllowanceEditPageClient: ({
		params,
	}: {
		params: Promise<{ employeeId: string }>;
	}) => {
		use(params);
		return <div>Employee allowance editor</div>;
	},
}));

const { default: EmployeeAllowanceEditPage } = await import("./page");
const { EmployeeAllowanceEditPageClient } = await import("./employee-allowance-edit-page-client");

describe("EmployeeAllowanceEditPage route boundary", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("renders the settings fallback while params remain unresolved", () => {
		resolveViewMock.mockReturnValue(new Promise<never>(() => {}));
		const page = EmployeeAllowanceEditPage({
			params: new Promise<never>(() => {}),
		});

		expect(page).not.toBeInstanceOf(Promise);
		render(page);

		expect(screen.getByLabelText("Loading settings")).toBeTruthy();
	});

	function guarded() {
		const page = EmployeeAllowanceEditPage({
			params: Promise.resolve({ employeeId: "emp-1" }),
		});
		return page.props.children as {
			type: (props: { params: Promise<{ employeeId: string }> }) => Promise<React.ReactElement>;
			props: { params: Promise<{ employeeId: string }> };
		};
	}

	it("enforces access on the server before rendering anything", async () => {
		resolveViewMock.mockRejectedValue(new Error("REDIRECT:/settings"));
		const guardedElement = guarded();

		await expect(guardedElement.type(guardedElement.props)).rejects.toThrow("REDIRECT:/settings");
		expect(resolveViewMock).toHaveBeenCalledOnce();
	});

	it("renders the allowance editor for an org admin", async () => {
		resolveViewMock.mockResolvedValue({ view: "allowance", organizationId: "org-1" });
		const guardedElement = guarded();
		const element = await guardedElement.type(guardedElement.props);

		expect(element.type).toBe(EmployeeAllowanceEditPageClient);
		expect(element.props).toMatchObject({ organizationId: "org-1" });
	});

	it("renders only the severe disability card for a non-admin holder of its permission (#2138)", async () => {
		resolveViewMock.mockResolvedValue({ view: "severeDisabilityOnly", organizationId: "org-1" });
		const guardedElement = guarded();
		render(await guardedElement.type(guardedElement.props));

		expect(await screen.findByText("Severe disability card only")).toBeTruthy();
		expect(screen.queryByText("Employee allowance editor")).toBeNull();
	});

	it("keeps params consumption in the client implementation", () => {
		const routeDirectory = resolve(
			process.cwd(),
			"src/app/[locale]/(app)/settings/vacation/employees/[employeeId]",
		);
		const pageSource = readFileSync(
			resolve(routeDirectory, "page.tsx"),
			"utf8",
		);
		const clientSource = readFileSync(
			resolve(routeDirectory, "employee-allowance-edit-page-client.tsx"),
			"utf8",
		);

		expect(pageSource).not.toMatch(/^\s*["']use client["'];/);
		expect(pageSource).toContain(
			"<Suspense fallback={<SettingsContentLoading width=\"standard\" />}>",
		);
		expect(pageSource).toContain("<EmployeeAllowanceEditPageClient");
		expect(pageSource).toContain("params={params}");
		expect(pageSource).not.toContain("use(params)");
		expect(clientSource).toMatch(/^\s*["']use client["'];/);
		expect(clientSource).toContain(
			"export function EmployeeAllowanceEditPageClient",
		);
		expect(clientSource).toContain("use(params)");
	});
});
