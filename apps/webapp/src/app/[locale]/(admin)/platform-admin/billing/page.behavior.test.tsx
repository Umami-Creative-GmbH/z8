/* @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	enabled: "true",
	results: [] as unknown[],
	limit: vi.fn(),
	order: vi.fn(),
	requestSession: vi.fn(),
	refresh: vi.fn(),
	syncSeats: vi.fn(),
	syncSuccess: vi.fn(),
	client: {
		data: null as { user: { id: string; role: string }; session: { id: string } } | null,
		isPending: false,
	},
}));
vi.mock("@/lib/auth/request-session", () => ({ getRequestSession: state.requestSession }));
vi.mock("@/lib/auth-client", () => ({
	useSession: () => state.client,
	authClient: { $store: { atoms: { session: { subscribe: () => () => {} } } } },
}));
vi.mock("@/env", () => ({
	env: {
		get BILLING_ENABLED() {
			return state.enabled;
		},
	},
}));
vi.mock("@/db", () => ({
	db: {
		select: () => {
			const result = state.results.shift();
			const query = Object.assign(
				Promise.resolve().then(() => {
					if (result instanceof Error) throw result;
					return result;
				}),
				{
					from: () => query,
					where: () => query,
					innerJoin: () => query,
					groupBy: () => query,
					orderBy: (value: unknown) => {
						state.order(value);
						return query;
					},
					limit: (value: number) => {
						state.limit(value);
						return query;
					},
				},
			);
			return query;
		},
	},
}));
vi.mock("@/tolgee/server", () => ({
	getTranslate: async () => (_key: string, fallback: string) => fallback,
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock("@/lib/navigation/locale-redirect", () => ({
	redirectWithLocale: (path: string) => {
		throw new Error(`redirect:${path}`);
	},
}));
vi.mock("./actions", () => ({ syncOrganizationSeatsAction: state.syncSeats }));
vi.mock("sonner", () => ({ toast: { success: state.syncSuccess, error: vi.fn() } }));

// Resolve only server async components; React renders every public presentation/control normally.
async function serverTree(node: ReactNode): Promise<ReactNode> {
	if (Array.isArray(node)) return Promise.all(node.map(serverTree));
	if (!isValidElement<{ children?: ReactNode }>(node)) return node;
	if (typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") {
		return serverTree(await (node.type as (props: unknown) => Promise<ReactNode>)(node.props));
	}
	return { ...node, props: { ...node.props, children: await serverTree(node.props.children) } };
}

async function resolvePage() {
	const Page = (await import("./page")).default;
	return serverTree(Page());
}

async function page() {
	const html = renderToStaticMarkup(await resolvePage());
	const document = new DOMParser().parseFromString(html, "text/html");
	return document;
}

function operator(id: string) {
	return { user: { id: "platform-operator", role: "admin" }, session: { id } };
}

function billingResults(name: string, seats: number) {
	const sub = {
		id: "sub-a",
		organizationId: "org-a",
		status: "trialing",
		currentSeats: seats,
		currentKioskSeats: 2,
		billingInterval: "year",
		trialEnd: new Date("2026-12-02T00:00:00Z"),
		currentPeriodEnd: new Date("2026-12-16T00:00:00Z"),
		createdAt: new Date("2026-11-14T12:00:00Z"),
	};
	return [
		[sub],
		[sub],
		[{ id: "org-a", name }],
		[{ organizationId: "org-a", total: 9 }],
		[{ organizationId: "org-a", total: 3 }],
	];
}

describe("platform billing public page", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.enabled = "true";
		state.client.data = operator("session-a");
		state.client.isPending = false;
		state.requestSession.mockResolvedValue(state.client.data);
		state.results = billingResults("A very long organization name", 12);
	});

	it("keeps identity, read-only status, all seat distinctions, billing dates and one named action in a responsive record", async () => {
		const doc = await page();
		expect(doc.querySelectorAll("h1")).toHaveLength(1);
		const table = doc.querySelector('table[data-mobile-layout="stacked"]');
		expect(table).not.toBeNull();
		const row = table?.querySelector("tbody tr");
		for (const value of ["A very long organization name", "Trial", "12", "9", "3", "Yearly"])
			expect(row?.textContent).toContain(value);
		expect(row?.querySelectorAll("button")).toHaveLength(1);
		expect(row?.querySelectorAll("select,input,[role=combobox]")).toHaveLength(0);
		expect(row?.querySelectorAll("td")).toHaveLength(9);
		expect(state.limit).toHaveBeenCalledWith(50);
		expect(state.order).toHaveBeenCalledTimes(1);
	});

	it("redirects billing-disabled deployments before reading records", async () => {
		state.enabled = "false";
		await expect(page()).rejects.toThrow("redirect:/platform-admin");
		expect(state.limit).not.toHaveBeenCalled();
		expect(state.results).toHaveLength(5);
		expect(state.requestSession).not.toHaveBeenCalled();
	});

	it.each([
		["signed out", null, "/sign-in"],
		[
			"organization administrator",
			{
				user: { id: "ordinary", role: "user" },
				session: { id: "ordinary-session", activeOrganizationId: "org-a" },
			},
			"/",
		],
		[
			"banned platform administrator",
			{ ...operator("session-a"), user: { ...operator("session-a").user, banned: true } },
			"/",
		],
		["missing session ID", { user: operator("session-a").user }, "/sign-in"],
	])("requires platform admission in the page when %s", async (_state, proof, destination) => {
		state.requestSession.mockResolvedValue(proof);
		await expect(page()).rejects.toThrow(`redirect:${destination}`);
		expect(state.results).toHaveLength(5);
	});

	it("waits for platform admission before starting either billing section", async () => {
		const admission = Promise.withResolvers<ReturnType<typeof operator>>();
		state.requestSession.mockReturnValue(admission.promise);
		const pendingPage = page();
		await vi.waitFor(() => expect(state.requestSession).toHaveBeenCalledTimes(1));
		expect(state.results).toHaveLength(5);
		admission.resolve(operator("session-a"));
		expect((await pendingPage).body.textContent).toContain("A very long organization name");
	});

	it("withholds late revenue, rows and Sync after the operator replaces their session", async () => {
		const view = render(await resolvePage());
		expect(screen.getByRole("button", { name: /sync seats for/i })).toBeTruthy();
		const metrics = Promise.withResolvers<unknown>();
		const rows = Promise.withResolvers<unknown>();
		const [oldMetrics, oldRows, ...related] = billingResults("Retired organization", 77);
		state.results = [metrics.promise, rows.promise, ...related];
		const late = resolvePage();
		await vi.waitFor(() => expect(state.results).toHaveLength(3));
		state.client.data = operator("session-b");
		state.requestSession.mockResolvedValue(state.client.data);
		metrics.resolve(oldMetrics);
		rows.resolve(oldRows);
		view.rerender(await late);

		expect(screen.queryByText("77", { exact: true })).toBeNull();
		expect(screen.queryByText("Retired organization")).toBeNull();
		expect(screen.queryByRole("button", { name: /sync seats for/i })).toBeNull();
		expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(2);

		state.results = billingResults("Current organization", 28);
		view.rerender(await resolvePage());
		expect(screen.getByText("Current organization")).toBeTruthy();
		expect(screen.getByRole("button", { name: /sync seats for/i })).toBeTruthy();
	});

	it("retires pending Sync feedback when a fresh response and replacement session arrive together", async () => {
		const pending = Promise.withResolvers<{ success: true; seats: number }>();
		state.syncSeats.mockReturnValueOnce(pending.promise);
		const view = render(await resolvePage());
		const sync = screen.getByRole<HTMLButtonElement>("button", { name: /sync seats for/i });
		fireEvent.click(sync);
		fireEvent.click(sync);
		expect(state.syncSeats).toHaveBeenCalledExactlyOnceWith("org-a");

		state.client.data = operator("session-b");
		state.requestSession.mockResolvedValue(state.client.data);
		state.results = billingResults("A very long organization name", 12);
		view.rerender(await resolvePage());
		await act(async () => pending.resolve({ success: true, seats: 9 }));

		expect(screen.queryByText(/Seats synced/)).toBeNull();
		expect(state.syncSuccess).not.toHaveBeenCalled();
		expect(state.refresh).not.toHaveBeenCalled();
		expect(
			screen.getByRole<HTMLButtonElement>("button", { name: /sync seats for/i }).disabled,
		).toBe(false);
	});

	it("distinguishes an empty successful result from an unavailable subscription read", async () => {
		state.results = [[], []];
		let doc = await page();
		expect(doc.body.textContent).toContain("No subscriptions yet");
		state.results = [[], new Error("database offline")];
		doc = await page();
		expect(doc.body.textContent).not.toContain("No subscriptions yet");
		const subscriptions = doc.querySelector('[aria-labelledby="billing-subscriptions-heading"]');
		expect(subscriptions?.textContent).toContain("Could not refresh data. Please try again.");
		expect(doc.querySelector("button")?.textContent).toContain("Retry");
		expect(doc.body.textContent).not.toContain("database offline");
	});
});
