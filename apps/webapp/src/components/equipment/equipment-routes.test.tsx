import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
	overview: vi.fn(),
	personal: vi.fn(),
	employee: vi.fn(),
	assignment: vi.fn(),
	item: vi.fn(),
}));
const redirect = vi.hoisted(() =>
	vi.fn((target: unknown) => {
		throw new Error(`redirect:${JSON.stringify(target)}`);
	}),
);
vi.mock("@/lib/organization/equipment/actions", () => ({
	getEquipmentOverview: api.overview,
	getMyEquipment: api.personal,
	getEmployeeEquipment: api.employee,
	getEquipmentAssignment: api.assignment,
	getEquipmentItem: api.item,
}));
vi.mock("next/navigation", () => ({
	notFound: () => {
		throw new Error("not_found");
	},
}));
vi.mock("@/tolgee/server", () => ({
	getTranslate: async () => (_key: string, fallback: string) => fallback,
}));
vi.mock("@/navigation", () => ({
	redirect,
	useRouter: () => ({ refresh: vi.fn() }),
	Link: ({ children, ...props }: React.ComponentProps<"a">) => (
		<a {...props}>{children}</a>
	),
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
vi.mock("./equipment-workspace", () => ({
	EquipmentOverview: ({ query }: { query: unknown }) => (
		<p>Equipment overview {JSON.stringify(query)}</p>
	),
	PersonalEquipment: ({ openAssignmentId }: { openAssignmentId?: string }) => (
		<p>Own retained equipment history open={openAssignmentId ?? "none"}</p>
	),
	EquipmentItemDetail: ({
		item,
		labelAction,
	}: {
		item: { identifier: string };
		labelAction?: React.ReactNode;
	}) => (
		<p>
			Item detail {item.identifier} {labelAction}
		</p>
	),
	EmployeeEquipment: ({ variant }: { variant: string }) => (
		<p>Scoped employee equipment {variant}</p>
	),
	EquipmentAssignmentDetail: ({ back }: { back: string }) => (
		<p>Assignment detail back={back}</p>
	),
}));
vi.mock("./equipment-labels", () => ({
	PrintLabelsButton: ({ items }: { items: { id: string; identifier: string }[] }) => (
		<button type="button">Print label for {items.map((item) => `${item.identifier}=${item.id}`).join(",")}</button>
	),
}));

import AssignmentPage from "@/app/[locale]/(app)/equipment/assignments/[assignmentId]/page";
import EmployeePage from "@/app/[locale]/(app)/equipment/employees/[employeeId]/page";
import ItemPage from "@/app/[locale]/(app)/equipment/items/[itemId]/page";
import OverviewPage from "@/app/[locale]/(app)/equipment/page";
import PersonalPage from "@/app/[locale]/(app)/my-equipment/page";

/** The page's streamed content: the Suspense boundary's only child, rendered. */
async function content(page: { props: { children: React.ReactElement } }) {
	const element = page.props.children as React.ReactElement<object> & {
		type: (props: object) => Promise<React.ReactElement>;
	};
	return renderToStaticMarkup(await element.type(element.props));
}

const assignmentId = "15390000-0000-4000-8000-000000000030";
beforeEach(() => vi.clearAllMocks());

it("opens officer employee equipment through its independent read and refuses a revoked or out-of-scope direct route", async () => {
	api.employee.mockResolvedValue({ success: true, data: {} });
	const page = () =>
		EmployeePage({
			params: Promise.resolve({
				employeeId: "15390000-0000-4000-8000-000000000002",
			}),
		});
	expect(await content(page())).toContain("Scoped employee equipment page");
	expect(api.employee).toHaveBeenCalledWith(
		"15390000-0000-4000-8000-000000000002",
	);
	api.employee.mockResolvedValue({
		success: false,
		code: "AuthorizationError",
	});
	await expect(content(page())).rejects.toThrow("not_found");
});

it("reads the whole scope for the overview and hands the URL filters to the list", async () => {
	api.overview.mockResolvedValue({ success: true, data: {} });
	const html = await content(
		OverviewPage({
			searchParams: Promise.resolve({
				former: "true",
				overdue: "true",
				holderId: "15370000-0000-4000-8000-000000000001",
			}),
		}),
	);
	// The key figures cover the reader's whole scope; the filters narrow the list.
	expect(api.overview).toHaveBeenCalledWith({});
	expect(html).toContain("Equipment overview");
	expect(html).toContain(
		JSON.stringify({
			status: "overdue",
			holderId: "15370000-0000-4000-8000-000000000001",
			typeId: null,
			former: "only",
		}).replaceAll('"', "&quot;"),
	);
});

it("offers an employee read retry and keeps a named heading while streaming", async () => {
	api.employee.mockResolvedValue({ success: false, code: "DatabaseError" });
	const page = EmployeePage({
		params: Promise.resolve({ employeeId: assignmentId }),
	});
	const html = await content(page);
	expect(html).toContain('aria-label="Reload equipment"');
	expect(html).toContain("Equipment could not be loaded.");
	expect(html.match(/<h1\b/g)).toHaveLength(1);
	const loading = renderToStaticMarkup(page.props.fallback);
	expect(loading).toContain("Employee equipment");
	expect(loading.match(/<h1\b/g)).toHaveLength(1);
});

it("keeps an unavailable overview distinct from zero holdings and offers a real read retry", async () => {
	api.overview.mockResolvedValue({ success: false, code: "DatabaseError" });
	const html = await content(
		OverviewPage({ searchParams: Promise.resolve({ overdue: "true" }) }),
	);
	expect(html).toContain('aria-label="Reload equipment"');
	expect(html).toContain("Equipment could not be loaded.");
	expect(html).not.toContain("Nothing issued yet");
	expect(html.match(/<h1\b/g)).toHaveLength(1);
});

it("opens the overview on outstanding returns without parameters and refuses the staff route when its read denies access", async () => {
	api.overview.mockResolvedValue({ success: true, data: {} });
	expect(
		await content(OverviewPage({ searchParams: Promise.resolve({}) })),
	).toContain("&quot;status&quot;:&quot;outstanding&quot;");
	api.overview.mockResolvedValue({
		success: false,
		code: "AuthorizationError",
	});
	await expect(
		content(OverviewPage({ searchParams: Promise.resolve({}) })),
	).rejects.toThrow("not_found");
});

it("opens the personal route through self-history only and refuses departed access", async () => {
	api.personal.mockResolvedValue({ success: true, data: {} });
	const page = PersonalPage();
	const element = page.props.children as React.ReactElement & {
		type: () => Promise<React.ReactElement>;
	};
	expect(renderToStaticMarkup(await element.type())).toContain(
		"Own retained equipment history",
	);
	expect(api.overview).not.toHaveBeenCalled();
	api.personal.mockResolvedValue({
		success: false,
		code: "AuthorizationError",
	});
	await expect(element.type()).rejects.toThrow("not_found");
});

it("keeps personal read failure distinct from empty equipment and offers retry with a named streaming heading", async () => {
	api.personal.mockResolvedValue({ success: false, code: "DatabaseError" });
	const page = PersonalPage();
	const html = await content(page);
	expect(html).toContain('aria-label="Reload equipment"');
	expect(html).toContain("Your equipment could not be loaded.");
	expect(html).not.toContain("No equipment recorded");
	expect(html.match(/<h1\b/g)).toHaveLength(1);
	const loading = renderToStaticMarkup(page.props.fallback);
	expect(loading).toContain("My equipment");
	expect(loading.match(/<h1\b/g)).toHaveLength(1);
});

describe("assignment page", () => {
	const page = (back?: string) =>
		AssignmentPage({
			params: Promise.resolve({ assignmentId }),
			searchParams: Promise.resolve(back ? { back } : {}),
		});

	it("opens one assignment through its own read and keeps a safe way back", async () => {
		api.assignment.mockResolvedValue({ success: true, data: {} });
		expect(await content(page("/equipment?overdue=true"))).toContain(
			"Assignment detail back=/equipment?overdue=true",
		);
		expect(api.assignment).toHaveBeenCalledWith(assignmentId);
		expect(await content(page("https://evil.test/"))).toContain(
			"Assignment detail back=/equipment<",
		);
	});

	it.each([
		[
			"another organization's or an out-of-scope assignment",
			"AuthorizationError",
		],
		["equipment switched off", "AuthorizationError"],
		["an invalid reference", "ValidationError"],
	])("reads %s as not found", async (_case, code) => {
		api.assignment.mockResolvedValue({ success: false, code });
		await expect(content(page())).rejects.toThrow("not_found");
	});

	it("shows a load failure without pretending the assignment is missing", async () => {
		api.assignment.mockResolvedValue({ success: false, code: "DatabaseError" });
		const html = await content(page());
		expect(html).toContain("Equipment could not be loaded.");
		expect(html).toContain('aria-label="Reload equipment"');
		expect(html.match(/<h1\b/g)).toHaveLength(1);
	});
});

it("opens the assignment My equipment was sent to", async () => {
	api.personal.mockResolvedValue({ success: true, data: {} });
	const html = await content(
		PersonalPage({ searchParams: Promise.resolve({ assignment: assignmentId }) }),
	);
	expect(html).toContain(`open=${assignmentId}`);
	expect(
		await content(PersonalPage({ searchParams: Promise.resolve({ assignment: "x" }) })),
	).toContain("open=none");
});

describe("item page (#2103)", () => {
	const itemId = "21030000-0000-4000-8000-000000000040";
	const page = () => ItemPage({ params: Promise.resolve({ locale: "de", itemId }) });

	it("opens one item through its own read", async () => {
		api.item.mockResolvedValue({
			success: true,
			data: { kind: "item", item: { identifier: "L-01" }, view: {} },
		});
		expect(await content(page())).toContain("Item detail L-01");
		expect(api.item).toHaveBeenCalledWith(itemId);
	});

	it("offers printing that item's label (#2105)", async () => {
		api.item.mockResolvedValue({
			success: true,
			data: { kind: "item", item: { id: itemId, identifier: "L-01" }, view: {} },
		});
		expect(await content(page())).toContain(`Print label for L-01=${itemId}`);
	});

	it("sends the holder without staff authority to their assignment in My equipment, in their locale", async () => {
		api.item.mockResolvedValue({
			success: true,
			data: { kind: "holder", assignmentId },
		});
		await expect(content(page())).rejects.toThrow("redirect:");
		expect(redirect).toHaveBeenCalledWith({
			href: `/my-equipment?assignment=${assignmentId}`,
			locale: "de",
		});
	});

	it.each([
		["another organization's, an out-of-scope or a missing item", "AuthorizationError"],
		["equipment switched off", "AuthorizationError"],
		["an invalid reference", "ValidationError"],
	])("reads %s as not found", async (_case, code) => {
		api.item.mockResolvedValue({ success: false, code });
		await expect(content(page())).rejects.toThrow("not_found");
		expect(redirect).not.toHaveBeenCalled();
	});

	it("shows a load failure without pretending the item is missing", async () => {
		api.item.mockResolvedValue({ success: false, code: "DatabaseError" });
		const html = await content(page());
		expect(html).toContain("Equipment could not be loaded.");
		expect(html).toContain('aria-label="Reload equipment"');
		expect(html.match(/<h1\b/g)).toHaveLength(1);
	});
});
