import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	attributeValue,
	jsxTags,
	maskExpressions,
	type PageWidth,
	pageWidthsIn,
	renderedPage,
	stripComments,
} from "@/test/route-page-frames";

/**
 * Guards the page width rules in docs/refs/ux-language.md. It reads source text,
 * so it can stop a page from choosing its own width but not prove how one looks.
 */

const WEBAPP_ROOT = process.cwd();
const APP_ROUTES_DIR = "src/app/[locale]/(app)";

/** Closed lists: every other route is standard. Adding one is a reviewed change. */
const WIDE_ROUTES: Record<string, string> = {
	"/": "A dashboard of widgets that people arrange across the whole frame.",
	"/today": "A dashboard that shows summaries and queues side by side.",
	"/time-tracking": "A dashboard with the week's records beside the clock and balances.",
	"/analytics/*": "Dashboards of charts with one column per period.",
	"/reports/*": "Reports with one column per month.",
	"/payroll": "A grid with one column per day of the payroll period.",
};

const CANVAS_ROUTES: Record<string, string> = {
	"/calendar": "People pan through time.",
	"/calendar/:employeeId": "The same calendar for one employee.",
	"/scheduling": "People plan shifts across time and employees.",
	"/organization": "People pan around the organization chart.",
};

/**
 * Shared components outside the route folders that use the wide or canvas width,
 * with the route that renders them.
 */
const SHARED_WIDTH_COMPONENTS: Record<string, string> = {
	"src/components/payroll/payroll-closed-months-workspace.tsx": "/payroll",
	"src/components/payroll/payroll-workspace.tsx": "/payroll",
};

/**
 * Suspended billing is the only app route without a page width. It renders without
 * the app navigation, as one centered notice.
 */
const ROUTE_WITHOUT_WIDTH = "/billing/suspended";
const CENTERED_BY_DESIGN: readonly string[] = [
	"src/app/[locale]/(app)/billing/suspended/suspended-billing-loading.tsx",
	"src/app/[locale]/(app)/billing/suspended/suspended-billing-content.tsx",
];

interface SourceFile {
	file: string;
	source: string;
}

/** The widths and options that the three page widths replaced. */
const OLD_CLASS = /(?<![\w/.-])page-(?:frame-full|frame|measure)(?![\w-])/;
const OLD_TAB_OPTION = /(?<![\w.$-])measure\s*\??\s*:/;
const OLD_ATTRIBUTE = /\smeasure(?=[\s=]|$)/;
/** They always have the standard width, so they take no width option. */
const FIXED_WIDTH_TAG = /^Settings(?:TabbedPage|PageSkeleton|ContentLoading)$/;

function usesOldWidth({ source }: SourceFile): boolean {
	const code = stripComments(source);
	return (
		OLD_CLASS.test(code) ||
		OLD_TAB_OPTION.test(code) ||
		jsxElements(source).some(({ tag, attributes }) => {
			const own = maskExpressions(attributes).replace(/"[^"]*"/g, '""');
			return OLD_ATTRIBUTE.test(own) || (FIXED_WIDTH_TAG.test(tag) && /\swidth=/.test(own));
		})
	);
}

/** Differences between a recorded list and the files that really need an entry. */
function compareWithList(actual: readonly string[], listed: readonly string[]) {
	return {
		unlisted: actual.filter((file) => !listed.includes(file)),
		stale: listed.filter((file) => !actual.includes(file)),
	};
}

function matchesRoute(route: string, pattern: string): boolean {
	if (!pattern.endsWith("/*")) return route === pattern;
	const base = pattern.slice(0, -2);
	return route === base || route.startsWith(`${base}/`);
}

function widthOfRoute(route: string): PageWidth {
	const isListed = (routes: Record<string, string>) =>
		Object.keys(routes).some((pattern) => matchesRoute(route, pattern));
	if (isListed(CANVAS_ROUTES)) return "canvas";
	return isListed(WIDE_ROUTES) ? "wide" : "standard";
}

/** One width for a file: routes that differ share the default, as in the app shell. */
function sharedWidthOf(routes: readonly string[]): PageWidth {
	const widths = new Set(routes.map(widthOfRoute));
	return widths.size === 1 ? [...widths][0] : "standard";
}

function toRoute(directory: string): string {
	const segments = directory
		.slice(APP_ROUTES_DIR.length)
		.split("/")
		.filter((segment) => segment && !/^\(.*\)$/.test(segment))
		.map((segment) => segment.replace(/^\[(.+)\]$/, ":$1"));
	return `/${segments.join("/")}`;
}

/**
 * The routes a file under the app routes renders for. Layouts and shared state files
 * cover every page below them; other files belong to the closest page above them.
 */
function routesOfFile(file: string, pageDirectories: readonly string[]): string[] {
	const parts = file.split("/");
	const name = parts.pop() ?? "";
	const coversChildren = /^(?:.*-)?layout\b|^(?:loading|error|not-found|template)\./.test(name);

	for (let directory = parts.join("/"); directory.startsWith(APP_ROUTES_DIR);) {
		if (!coversChildren && pageDirectories.includes(directory)) return [toRoute(directory)];
		const below = pageDirectories.filter(
			(page) => page === directory || page.startsWith(`${directory}/`),
		);
		if (below.length > 0) return below.map(toRoute);
		directory = directory.slice(0, directory.lastIndexOf("/"));
	}
	return [];
}

function widthViolations(
	{ file, source }: SourceFile,
	pageDirectories: readonly string[],
	sharedComponents: Record<string, string> = SHARED_WIDTH_COMPONENTS,
): string[] {
	const isRouteFile = file.startsWith(`${APP_ROUTES_DIR}/`);
	const sharedRoute = sharedComponents[file];
	const routes = isRouteFile
		? routesOfFile(file, pageDirectories)
		: sharedRoute
			? [sharedRoute]
			: [];

	return pageWidthsIn(source).flatMap((width) => {
		if (routes.length === 0) {
			return width === "standard" ? [] : [`${file}: page-${width} outside an allowed route`];
		}
		const expected = sharedWidthOf(routes);
		if (width === expected) return [];
		return [`${file}: page-${width}, but ${routes.join(", ")} should be ${expected}`];
	});
}

/** The layouts around a page, closest first, without the one that holds the navigation. */
function layoutsAround(page: string): string[] {
	const layouts: string[] = [];
	for (
		let directory = page.slice(0, page.lastIndexOf("/"));
		directory.startsWith(`${APP_ROUTES_DIR}/`);
		directory = directory.slice(0, directory.lastIndexOf("/"))
	) {
		layouts.push(`${directory}/layout.tsx`);
	}
	return layouts;
}

/**
 * Follows what a page renders. Once loaded it needs its route's width exactly once: on
 * the page itself or on a layout around it. A fallback that stands in for that width
 * needs the same one. Pages that only redirect need none.
 */
function routeWidthProblem(
	page: string,
	read: (file: string) => string | undefined,
): string | undefined {
	const route = toRoute(page.slice(0, page.lastIndexOf("/")));
	const expected = widthOfRoute(route);
	const { frames, nested, centeredErrors, fallbacks, hasContent, redirects } = renderedPage(
		page,
		read,
	);
	const framedLayouts = layoutsAround(page)
		.filter((layout) => read(layout) !== undefined)
		.map((layout) => ({ layout, frames: renderedPage(layout, read).frames }))
		.filter((layout) => layout.frames.length > 0);
	if (!hasContent && redirects && frames.length === 0) return undefined;

	const all = [...frames, ...framedLayouts.flatMap((layout) => layout.frames)];
	if (all.length === 0) return `${route}: no page width`;
	const wrong = all.find(({ width }) => width !== expected);
	if (wrong) return `${route}: page-${wrong.width} in ${wrong.file}, but it is ${expected}`;
	if (framedLayouts.length + Number(frames.length > 0) > 1)
		return `${route}: a page width inside the one of ${framedLayouts[0].layout}`;
	if (nested.length > 0) return `${route}: a page width inside another in ${nested[0]}`;
	if (centeredErrors.length > 0) return `${route}: a centered error in ${centeredErrors[0]}`;
	for (const fallback of fallbacks) {
		const other = fallback.frames.find(({ width }) => width !== expected);
		if (other)
			return `${route}: loads as page-${other.width} in ${fallback.file}, but it is ${expected}`;
		if (fallback.replacesFrame && fallback.frames.length === 0)
			return `${route}: loads without a page width in ${fallback.file}`;
	}
	return undefined;
}

interface JsxElement {
	tag: string;
	isReturned: boolean;
	attributes: string;
	classes: string[];
}

/** Class names without variants. Classes aimed at children (`*:`, `[&>p]:`) are left out. */
function toClasses(value: string): string[] {
	return value
		.split(/[\s"'`{}(),]+/)
		.filter((token) => token && !/(?:^|:)(?:\*{1,2}:|\[&[^\]]*[\s>_~+])/.test(token))
		.map((token) => token.replace(/^(?:(?:[^\s:[\]]|\[[^\]]*\])+:)+/, "").replace(/^!|!$/g, ""));
}

function jsxElements(source: string): JsxElement[] {
	const code = stripComments(source);
	return jsxTags(code).map(({ tag, attributes, start }) => ({
		tag,
		isReturned: /\breturn\s*\(?\s*(?:<>\s*)?$/.test(code.slice(0, start)),
		attributes,
		classes: toClasses(attributeValue(attributes, "className")),
	}));
}

const BLOCK_TAG = /^(?:div|section|main|article|form|fieldset|Card|LoadingRegion)$/;
const OWN_MAX_WIDTH = /^(?:max-w-(?!full$|none$)|container$)/;
/** From 56rem, the widest column inside a page. Smaller limits on a nested block bound its text. */
const PAGE_SCALE_MAX_WIDTH = /^(?:max-w-(?:[4-7]xl|screen-\w+)|container)$/;
const AUTO_MARGIN = /^(?:m|mx|ms|me|ml|mr)-auto$/;
const CENTERS_CHILDREN = /^(?:justify|justify-items|place-items|place-content)-center$/;
/** A flex row may center a small state inside a page, so only grids count without `flex-1`. */
const CENTERS_GRID_ITEMS = /^(?:justify-items|place-items|place-content)-center$/;
const CENTERING =
	/^(?:items-center|justify-center|justify-items-center|place-(?:items|content)-center|self-center|justify-self-center)$/;

function isPageScale(name: string): boolean {
	const [, size, unit] = name.match(/^max-w-\[([\d.]+)(rem|px)\]$/) ?? [];
	if (size) return Number(size) * (unit === "rem" ? 16 : 1) >= 896;
	return PAGE_SCALE_MAX_WIDTH.test(name);
}

/** `AppErrorState` centers its message unless it gets the page width of the app routes. */
function isCenteredError({ tag, attributes }: JsxElement, { file }: SourceFile): boolean {
	return (
		tag === "AppErrorState" &&
		file.startsWith(`${APP_ROUTES_DIR}/`) &&
		!/\swidth="standard"/.test(maskExpressions(attributes))
	);
}

/** Whether a file can hold a page root: anything in the route folders, or a component with the page heading. */
function ownsPage({ file, source }: SourceFile): boolean {
	return (
		file.startsWith(`${APP_ROUTES_DIR}/`) ||
		(file.startsWith("src/components/") && /<PageHeader\b/.test(source))
	);
}

function hasSelfSizedPageRoot(candidate: SourceFile): boolean {
	const isRouteEntry = /\/(?:page|layout|loading|error|not-found|template)\.tsx$/.test(
		candidate.file,
	);
	return jsxElements(candidate.source).some((element) => {
		if (isCenteredError(element, candidate)) return true;
		const { tag, isReturned, classes } = element;
		const has = (pattern: RegExp) => classes.some((name) => pattern.test(name));
		const centers = has(AUTO_MARGIN) || has(CENTERING);
		if (has(/^page-(?:standard|wide|canvas)$/)) return centers || has(OWN_MAX_WIDTH);
		if (!BLOCK_TAG.test(tag) || !ownsPage(candidate)) return false;
		const fillsPage = has(/^flex-1$/) || has(/^min-h-(?:screen|svh|dvh|full)$/);
		return (
			classes.some(isPageScale) ||
			(has(AUTO_MARGIN) && has(OWN_MAX_WIDTH)) ||
			(fillsPage && (has(CENTERS_CHILDREN) || (has(/^flex-col$/) && has(/^items-center$/)))) ||
			(isReturned &&
				isRouteEntry &&
				(has(OWN_MAX_WIDTH) || has(AUTO_MARGIN) || has(CENTERS_GRID_ITEMS)))
		);
	});
}

// Pages and their class names live in .tsx files anywhere, or in .ts files beside them.
const SOURCE_FILES: SourceFile[] = globSync(
	["src/**/*.tsx", "src/app/?locale?/**/*.ts", "src/components/**/*.ts"],
	{ cwd: WEBAPP_ROOT },
)
	.map((file) => file.replaceAll("\\", "/"))
	.filter((file) => !/\.(?:test|spec)\.tsx?$/.test(file))
	.sort()
	.map((file) => ({ file, source: readFileSync(join(WEBAPP_ROOT, file), "utf8") }));

const PAGE_DIRECTORIES = SOURCE_FILES.filter(
	({ file }) => file.startsWith(`${APP_ROUTES_DIR}/`) && file.endsWith("/page.tsx"),
).map(({ file }) => file.slice(0, -"/page.tsx".length));

/** The loading, error and not-found states that Next shows for every route below them. */
const SHARED_STATES = [
	...SOURCE_FILES.filter(
		({ file }) =>
			file.startsWith(`${APP_ROUTES_DIR}/`) && /\/(?:loading|error|not-found)\.tsx$/.test(file),
	).map(({ file }) => ({ file, component: "default" })),
	{ file: `${APP_ROUTES_DIR}/app-layout-shell.tsx`, component: "AuthenticatedAppShell" },
	{ file: `${APP_ROUTES_DIR}/settings/layout.tsx`, component: "SettingsLayoutLoading" },
];

const SOURCES = new Map(SOURCE_FILES.map(({ file, source }) => [file, source]));
const readSource = (file: string) => {
	const known = SOURCES.get(file);
	if (known !== undefined) return known;
	const path = join(WEBAPP_ROOT, file);
	const source = existsSync(path) ? readFileSync(path, "utf8") : undefined;
	if (source !== undefined) SOURCES.set(file, source);
	return source;
};

describe("page width source guard", () => {
	it("finds no old width or width option", () => {
		expect(SOURCE_FILES.filter(usesOldWidth).map(({ file }) => file)).toEqual([]);
	});

	it("gives every app route its width, except suspended billing", () => {
		const problems = PAGE_DIRECTORIES.map((directory) =>
			routeWidthProblem(`${directory}/page.tsx`, readSource),
		).filter((problem) => problem !== undefined);

		expect(PAGE_DIRECTORIES.length).toBeGreaterThan(100);
		expect(problems).toEqual([`${ROUTE_WITHOUT_WIDTH}: no page width`]);
		// It reads most of the app's components, which takes longer on a busy machine.
	}, 60_000);

	it.each(SHARED_STATES)("gives $component in $file the width of the routes it covers", (state) => {
		const { frames, nested, centeredErrors } = renderedPage(
			state.file,
			readSource,
			state.component,
		);
		const expected = sharedWidthOf(routesOfFile(state.file, PAGE_DIRECTORIES));
		expect({ nested, centeredErrors }).toEqual({ nested: [], centeredErrors: [] });

		expect([...new Set(frames.map(({ width }) => width))]).toEqual([expected]);
	});

	it("uses each width only for the routes that have it", () => {
		expect(SOURCE_FILES.flatMap((file) => widthViolations(file, PAGE_DIRECTORIES))).toEqual([]);
	});

	it("keeps page roots from centering or bounding themselves", () => {
		const actual = SOURCE_FILES.filter(hasSelfSizedPageRoot).map(({ file }) => file);

		expect(compareWithList(actual, CENTERED_BY_DESIGN)).toEqual({ unlisted: [], stale: [] });
	});

	it("lists only wide and canvas routes and components that exist, each with a reason", () => {
		const routes = PAGE_DIRECTORIES.map(toRoute);
		const entries = Object.entries({ ...WIDE_ROUTES, ...CANVAS_ROUTES });
		const wideComponents = SOURCE_FILES.filter(({ source }) =>
			pageWidthsIn(source).some((width) => width !== "standard"),
		).map(({ file }) => file);

		expect(
			entries.filter(([pattern]) => !routes.some((route) => matchesRoute(route, pattern))),
		).toEqual([]);
		expect(entries.filter(([, reason]) => !reason.trim() || reason.includes("\n"))).toEqual([]);
		expect(compareWithList(wideComponents, Object.keys(SHARED_WIDTH_COMPONENTS)).stale).toEqual([]);
	});
});

describe("page width guard rules", () => {
	const file = (source: string, name = "src/components/example.tsx"): SourceFile => ({
		file: name,
		source,
	});
	const routeFile = (path: string, source: string) => file(source, `${APP_ROUTES_DIR}/${path}`);

	it.each([
		'<div className="flex page-frame" />',
		'<div className="page-frame-full" />',
		'<div className={cn("lg:page-measure", className)} />',
		"<SettingsTabbedPage\n\tmeasure\n\ttabs={tabs}\n/>",
		"<SettingsTabbedPage measure={isForm} tabs={tabs} />",
		'<SettingsPageSkeleton measure label="Loading" />',
		'<SettingsTabbedPage width="standard" tabs={tabs} />',
		'<SettingsTabbedPage<HubTab> width="standard" tabs={tabs} />',
		'<SettingsPageSkeleton width="wide" label="Loading" />',
		"<SettingsContentLoading width={width} />",
		'const tabs = [{ value: "a", measure: true }];',
		'<input accept="image/*" /><div className="page-frame" />{/* note */}',
	])("reports an old width in %s", (source) => {
		expect(usesOldWidth(file(source))).toBe(true);
	});

	it.each([
		'<div className="page-standard" />',
		'import { payrollPdfPage } from "./page-frame";',
		"/** Used to be `page-frame`. */",
		"// page-measure\nmeasure();\nnew ResizeObserver(measure);",
		"<SettingsTabbedPage tabs={tabs} />",
		'<SettingsTabbedPage tabs={[{ panel: <Chart width="standard" /> }]} />',
		'<SettingsPageSkeleton label="Loading measure settings" /><p>We measure time</p>',
		'<AppErrorState width="standard" />',
	])("accepts %s", (source) => {
		expect(usesOldWidth(file(source))).toBe(false);
	});

	const PAGE = `${APP_ROUTES_DIR}/team/page.tsx`;
	const project = (files: Record<string, string>) => (name: string) =>
		files[name.replace(`${APP_ROUTES_DIR}/`, "")];
	const component = (name: string, jsx: string) =>
		`export function ${name}() {\n\treturn ${jsx};\n}\n`;
	const pageOf = (jsx: string) =>
		`import { List } from "./list";\n\nexport default function Page() {\n\treturn ${jsx};\n}\n`;
	const framedLoading = component("Loading", '<div className="page-standard" />');
	const importing = (names: string, from: string, jsx: string) =>
		`import { ${names} } from "${from}";\n\nexport default function Page() {\n\treturn ${jsx};\n}\n`;
	const tabbedPage = component(
		"SettingsTabbedPage",
		'<div className="page-standard">{tabs.map((tab) => tab.panel)}</div>',
	);
	const placeholder = component("Placeholder", '<div className={cn(frame ?? "page-standard")} />');
	const pageSkeleton = component(
		"SettingsPageSkeleton",
		'<div className={framed ? "page-standard" : undefined} />',
	);
	const errorState = component(
		"AppErrorState",
		'width === "standard" ? <div className="page-standard" /> : <p />',
	);

	it.each([
		["has its width", { "team/page.tsx": pageOf('<div className="page-standard" />') }],
		[
			"renders a component with its width",
			{
				"team/page.tsx": pageOf("<Suspense fallback={<List />}><List /></Suspense>"),
				"team/list.tsx": component("List", '<div className="page-standard" />'),
			},
		],
		[
			"loads that component on demand",
			{
				"team/page.tsx": `const List = dynamic(() => import("./list").then((m) => m.List));\n\nexport default function Page() {\n\treturn <List />;\n}\n`,
				"team/list.tsx": component("List", '<div className="page-standard" />'),
			},
		],
		[
			"has a layout with its width",
			{
				"team/page.tsx": pageOf("<p />"),
				"team/layout.tsx": pageOf('<div className="page-standard">{children}</div>'),
			},
		],
		[
			"only redirects",
			{
				"team/page.tsx": `${framedLoading}function Redirect() {\n\treturn redirectWithLocale("/");\n}\n\n${pageOf("<Suspense fallback={<Loading />}><Redirect /></Suspense>").split("\n\n")[1]}`,
			},
		],
		[
			"has a width in each of its alternative states",
			{
				"team/page.tsx": importing(
					"List",
					"./list",
					'missing ? <div className="page-standard" /> : <List />',
				),
				"team/list.tsx": component("List", '<div className="page-standard" />'),
			},
		],
		[
			"loads at its own width, given as a prop",
			{
				"today/page.tsx": importing(
					"Placeholder",
					"./list",
					'<Suspense fallback={<Placeholder frame="page-wide" />}><div className="page-wide" /></Suspense>',
				),
				"today/list.tsx": placeholder,
			},
			"today/page.tsx",
		],
		[
			"uses one component framed while it loads and plain inside its width",
			{
				"team/page.tsx": importing(
					"SettingsPageSkeleton",
					"./list",
					'<Suspense fallback={<SettingsPageSkeleton label="Loading" />}><div className="page-standard"><SettingsPageSkeleton framed={false} /></div></Suspense>',
				),
				"team/list.tsx": pageSkeleton,
			},
		],
		[
			"passes its own width to a wrapper",
			{
				"today/page.tsx": importing(
					"Wrapper",
					"./list",
					'<Wrapper frame="page-wide"><p /></Wrapper>',
				),
				"today/list.tsx": component(
					"Wrapper",
					'<div className={cn(frame ?? "page-standard")}>{children}</div>',
				),
			},
			"today/page.tsx",
		],
		[
			"has a plain fallback inside its width",
			{
				"team/page.tsx": importing(
					"SettingsPageSkeleton",
					"./list",
					'<div className="page-standard"><Suspense fallback={<SettingsPageSkeleton framed={false} />}><p /></Suspense></div>',
				),
				"team/list.tsx": pageSkeleton,
			},
		],
	] as [string, Record<string, string>, string?][])(
		"accepts a route that %s",
		(_name, files, page = "team/page.tsx") => {
			expect(routeWidthProblem(`${APP_ROUTES_DIR}/${page}`, project(files))).toBeUndefined();
		},
	);

	it.each([
		["has no width", { "team/page.tsx": pageOf("<p />") }, "no page width"],
		[
			"has its width only while it loads",
			{
				"team/page.tsx": pageOf("<Suspense fallback={<List />}><p /></Suspense>"),
				"team/list.tsx": component("List", '<div className="page-standard" />'),
			},
			"no page width",
		],
		[
			"redirects some people and has no width for the others",
			{ "team/page.tsx": pageOf('allowed ? <p /> : redirect("/")') },
			"no page width",
		],
		[
			"renders a component with another width",
			{
				"team/page.tsx": pageOf("<List />"),
				"team/list.tsx": component("List", '<div className="page-wide" />'),
			},
			"but it is standard",
		],
		[
			"repeats the width of its layout",
			{
				"team/page.tsx": pageOf('<div className="page-standard" />'),
				"team/layout.tsx": pageOf('<div className="page-standard">{children}</div>'),
			},
			"a page width inside",
		],
		[
			"writes its width twice, one inside the other",
			{
				"team/page.tsx": pageOf(
					'<div className="page-standard"><section className="page-standard" /></div>',
				),
			},
			"a page width inside another",
		],
		[
			"wraps a component that brings the width",
			{
				"team/page.tsx": importing(
					"SettingsTabbedPage",
					"./list",
					'<div className="page-standard"><SettingsTabbedPage tabs={tabs} /></div>',
				),
				"team/list.tsx": tabbedPage,
			},
			"a page width inside another",
		],
		[
			"puts a page inside a tab",
			{
				"team/page.tsx": importing(
					"Loading, SettingsTabbedPage",
					"./list",
					"<SettingsTabbedPage tabs={[{ panel: <Loading /> }]} />",
				),
				"team/list.tsx": `${tabbedPage}\n${framedLoading}`,
			},
			"a page width inside another",
		],
		[
			"renders a shared component without its width",
			{
				"team/page.tsx": importing(
					"SettingsPageSkeleton",
					"./list",
					'<SettingsPageSkeleton framed={false} label="Loading" />',
				),
				"team/list.tsx": pageSkeleton,
			},
			"no page width",
		],
		[
			"centers an error through a component outside the route folders",
			{
				"team/page.tsx": importing(
					"TeamError",
					"./list",
					'failed ? <TeamError /> : <div className="page-standard" />',
				),
				"team/list.tsx": `${component("TeamError", '<AppErrorState variant="error" />')}\n${errorState}`,
			},
			"a centered error",
		],
		[
			"loads with the placeholder of a wide route",
			{
				"team/page.tsx": importing(
					"TodayLoading",
					"./list",
					'<Suspense fallback={<TodayLoading />}><div className="page-standard" /></Suspense>',
				),
				"team/list.tsx": component("TodayLoading", '<div className="page-wide" />'),
			},
			"loads as page-wide",
		],
		[
			"nests its width while it loads",
			{
				"team/page.tsx": importing(
					"Loading",
					"./list",
					'<Suspense fallback={<Loading />}><div className="page-standard" /></Suspense>',
				),
				"team/list.tsx": component(
					"Loading",
					'<div className="page-standard"><div className="page-standard" /></div>',
				),
			},
			"a page width inside another",
		],
		[
			"nests its width in a fallback written in place",
			{
				"team/page.tsx": pageOf(
					'<Suspense fallback={<div className="page-standard"><p className="page-standard" /></div>}><div className="page-standard" /></Suspense>',
				),
			},
			"a page width inside another",
		],
		[
			"has its width only in the fallback of a component it also renders plain",
			{
				"team/page.tsx": importing(
					"SettingsPageSkeleton",
					"./list",
					'<Suspense fallback={<SettingsPageSkeleton label="Loading" />}><SettingsPageSkeleton framed={false} /></Suspense>',
				),
				"team/list.tsx": pageSkeleton,
			},
			"no page width",
		],
		[
			"loads with a centered error",
			{
				"team/page.tsx": importing(
					"TeamError",
					"./list",
					'<div className="page-standard"><Suspense fallback={<TeamError />}><p /></Suspense></div>',
				),
				"team/list.tsx": `${component("TeamError", '<AppErrorState variant="error" />')}\n${errorState}`,
			},
			"a centered error",
		],
		[
			"loads without its width",
			{
				"team/page.tsx": pageOf(
					'<Suspense fallback={<p />}><div className="page-standard" /></Suspense>',
				),
			},
			"loads without a page width",
		],
	] as [string, Record<string, string>, string][])(
		"reports a route that %s",
		(_name, files, problem) => {
			expect(routeWidthProblem(PAGE, project(files))).toContain(problem);
		},
	);

	it.each([
		['<SettingsPageSkeleton framed={false} label="Loading" />', []],
		['<SettingsPageSkeleton label="Loading" />', ["standard"]],
		["<TeamError />", []],
	])("reads the width of a loading or error state that renders %s", (jsx, widths) => {
		const { frames } = renderedPage(
			"loading.tsx",
			project({
				"loading.tsx": importing("SettingsPageSkeleton, TeamError", "./shared", jsx),
				"shared.tsx": `${pageSkeleton}\n${component("TeamError", '<AppErrorState variant="error" />')}\n${errorState}`,
			}),
		);

		expect(frames.map(({ width }) => width)).toEqual(widths);
	});

	it("reports both a new user and a listed file that no longer needs its entry", () => {
		expect(compareWithList(["kept.tsx", "new.tsx"], ["kept.tsx", "moved.tsx"])).toEqual({
			unlisted: ["new.tsx"],
			stale: ["moved.tsx"],
		});
	});

	it.each([
		["payroll/page.tsx", "page-wide", true],
		["payroll/payroll-failure-state.tsx", "page-wide", true],
		["payroll/page.tsx", "page-standard", false],
		["payroll/work-balances/page.tsx", "page-wide", false],
		["payroll/work-balances/[employeeId]/page.tsx", "page-standard", true],
		["payroll/loading.tsx", "page-wide", false],
		["payroll/layout.tsx", "page-wide", false],
		["analytics/layout.tsx", "page-wide", true],
		["reports/projects/page.tsx", "page-wide", true],
		["calendar/[employeeId]/page.tsx", "page-canvas", true],
		["calendar/page.tsx", "page-wide", false],
		["page.tsx", "page-wide", true],
		["layout.tsx", "page-wide", false],
		["app-layout-shell.tsx", "page-wide", false],
		// Routes of several widths below: they share the default.
		["app-layout-shell.tsx", "page-standard", true],
		["payroll/loading.tsx", "page-standard", true],
		["scheduling/loading.tsx", "page-standard", false],
		["settings/page.tsx", "page-standard", true],
		["settings/calendar/page.tsx", "page-canvas", false],
		["team/loading.tsx", "page-standard", true],
		["billing/notice.tsx", "page-wide", false],
	])("checks %s with %s", (path, className, allowed) => {
		const violations = widthViolations(
			routeFile(path, `<div className="${className}" />`),
			PAGE_DIRECTORIES,
		);

		expect(violations.length === 0).toBe(allowed);
	});

	it("allows wide in a shared component only when it is listed for a wide route", () => {
		const workspace = file('<div className="page-wide" />', "src/components/workspace.tsx");
		const check = (listed: Record<string, string>) =>
			widthViolations(workspace, PAGE_DIRECTORIES, listed).length;

		expect(check({})).toBe(1);
		expect(check({ [workspace.file]: "/settings/teams" })).toBe(1);
		expect(check({ [workspace.file]: "/payroll" })).toBe(0);
	});

	it.each([
		'return <div className="page-standard mx-auto" />;',
		'return <div className={cn("page-wide", isForm && "lg:max-w-5xl")} />;',
		'return <div className="page-standard flex flex-col items-center" />;',
		'return <div onClick={() => go()} className="mx-auto max-w-xl p-6" />;',
		'return <div><div className="max-w-6xl" /></div>;',
		'return <section className="max-w-[88rem]" />;',
		'return (\n\t<div className="max-w-2xl p-6" />\n);',
		'return <div className="flex flex-1 items-center justify-center" />;',
		'return <div className="flex flex-1 flex-col items-center" />;',
		'return <main className="mx-auto w-2/3" />;',
		'return <div title="a > b" className="page-standard mx-auto" />;',
		'return <Frame header={<div className="flex" />} className="page-standard mx-auto" />;',
		'return <div className="grid place-items-center" />;',
		'return <AppErrorState variant="error" />;',
	])("reports a page root that sizes or centers itself in %s", (source) => {
		expect(hasSelfSizedPageRoot(routeFile("team/page.tsx", source))).toBe(true);
	});

	it.each([
		'return <div className="page-standard flex flex-1 flex-col gap-6" />;',
		'return <AppErrorState variant="error" width="standard" />;',
		'return <div className="page-standard max-w-full [&>p]:max-w-prose" />;',
		'return <div className="page-standard"><p className="max-w-3xl" /></div>;',
		'return <div className="page-standard"><div className="max-w-3xl" /></div>;',
		'return <div className="flex items-center justify-center py-12" />;',
		'return <div className="page-standard"><div className="flex h-72 items-center justify-center" /></div>;',
	])("accepts %s", (source) => {
		expect(hasSelfSizedPageRoot(routeFile("team/page.tsx", source))).toBe(false);
	});

	it("covers components that render the page heading, but not other components", () => {
		const source = '<div className="mx-auto max-w-5xl" />';

		expect(hasSelfSizedPageRoot(file(`<PageHeader title="Team" />${source}`))).toBe(true);
		expect(hasSelfSizedPageRoot(file(source))).toBe(false);
	});
});
