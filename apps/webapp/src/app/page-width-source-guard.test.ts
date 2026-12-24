import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guards the page width rules in docs/refs/ux-language.md. It reads source text,
 * so it can stop a page from choosing its own width but not prove how one looks.
 */

const WEBAPP_ROOT = process.cwd();
const APP_ROUTES_DIR = "src/app/[locale]/(app)";

type PageWidth = "standard" | "wide" | "canvas";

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
const SHARED_WIDTH_COMPONENTS: Record<string, string> = {};

/** Files that still use the old widths. This list may only shrink (#2395). */
const LEGACY_WIDTH_FILES: readonly string[] = [
	"src/app/[locale]/(app)/absences/page.tsx",
	"src/app/[locale]/(app)/analytics/layout.tsx",
	"src/app/[locale]/(app)/approvals/deputy-decisions/[absenceId]/deputy-decisions-view.tsx",
	"src/app/[locale]/(app)/approvals/deputy-decisions/[absenceId]/page.tsx",
	"src/app/[locale]/(app)/approvals/inbox/approval-inbox-gate.tsx",
	"src/app/[locale]/(app)/approvals/inbox/approval-inbox-view.tsx",
	"src/app/[locale]/(app)/approvals/inbox/components/approval-inbox-error-state.tsx",
	"src/app/[locale]/(app)/approvals/inbox/components/approval-inbox-loading-state.tsx",
	"src/app/[locale]/(app)/approvals/review/[organizationId]/[kind]/[id]/approval-review-view.tsx",
	"src/app/[locale]/(app)/billable-time/hand-off/page.tsx",
	"src/app/[locale]/(app)/calendar/[employeeId]/page.tsx",
	"src/app/[locale]/(app)/calendar/page.tsx",
	"src/app/[locale]/(app)/driving-licence/page.tsx",
	"src/app/[locale]/(app)/equipment/assignments/[assignmentId]/page.tsx",
	"src/app/[locale]/(app)/equipment/employees/[employeeId]/page.tsx",
	"src/app/[locale]/(app)/equipment/items/[itemId]/page.tsx",
	"src/app/[locale]/(app)/equipment/page.tsx",
	"src/app/[locale]/(app)/my-documents/page.tsx",
	"src/app/[locale]/(app)/my-equipment/page.tsx",
	"src/app/[locale]/(app)/my-requests/my-requests-client.tsx",
	"src/app/[locale]/(app)/my-requests/page.tsx",
	"src/app/[locale]/(app)/notifications/page.tsx",
	"src/app/[locale]/(app)/organization/page.tsx",
	"src/app/[locale]/(app)/page.tsx",
	"src/app/[locale]/(app)/payroll/page.tsx",
	"src/app/[locale]/(app)/payroll/work-balances/[employeeId]/page.tsx",
	"src/app/[locale]/(app)/payroll/work-balances/page.tsx",
	"src/app/[locale]/(app)/payroll/work-balances/work-balances-view.tsx",
	"src/app/[locale]/(app)/personnel-files/[employeeId]/page.tsx",
	"src/app/[locale]/(app)/personnel-files/document-requests/page.tsx",
	"src/app/[locale]/(app)/personnel-files/due-for-deletion/page.tsx",
	"src/app/[locale]/(app)/personnel-files/page.tsx",
	"src/app/[locale]/(app)/personnel-files/payslip-batches/[batchId]/page.tsx",
	"src/app/[locale]/(app)/personnel-files/payslip-batches/page.tsx",
	"src/app/[locale]/(app)/personnel-files/sick-leave/page.tsx",
	"src/app/[locale]/(app)/reports/layout.tsx",
	"src/app/[locale]/(app)/scheduling/loading.tsx",
	"src/app/[locale]/(app)/scheduling/page.tsx",
	"src/app/[locale]/(app)/settings/approval-policies/approval-settings-loading.tsx",
	"src/app/[locale]/(app)/settings/approval-policies/page.tsx",
	"src/app/[locale]/(app)/settings/audit-export/page.tsx",
	"src/app/[locale]/(app)/settings/avv/page.tsx",
	"src/app/[locale]/(app)/settings/billable-time/billable-time-settings-shell.tsx",
	"src/app/[locale]/(app)/settings/billing/page.tsx",
	"src/app/[locale]/(app)/settings/calendar/page.tsx",
	"src/app/[locale]/(app)/settings/clocking/page.tsx",
	"src/app/[locale]/(app)/settings/closed-months/page.tsx",
	"src/app/[locale]/(app)/settings/compliance/works-council/page.tsx",
	"src/app/[locale]/(app)/settings/contracts/page.tsx",
	"src/app/[locale]/(app)/settings/custom-fields/page.tsx",
	"src/app/[locale]/(app)/settings/customers/page.tsx",
	"src/app/[locale]/(app)/settings/demo/page.tsx",
	"src/app/[locale]/(app)/settings/driving-licence/page.tsx",
	"src/app/[locale]/(app)/settings/employees/[employeeId]/employee-detail-page-client.tsx",
	"src/app/[locale]/(app)/settings/employees/[employeeId]/employee-personal-details-page.tsx",
	"src/app/[locale]/(app)/settings/employees/employees-page-client.tsx",
	"src/app/[locale]/(app)/settings/employees/loading.tsx",
	"src/app/[locale]/(app)/settings/enterprise/api-keys/[keyId]/page.tsx",
	"src/app/[locale]/(app)/settings/enterprise/api-keys/loading-content.tsx",
	"src/app/[locale]/(app)/settings/enterprise/api-keys/page-client.tsx",
	"src/app/[locale]/(app)/settings/enterprise/domains/page.tsx",
	"src/app/[locale]/(app)/settings/enterprise/email/page.tsx",
	"src/app/[locale]/(app)/settings/enterprise/identity-setup/page.tsx",
	"src/app/[locale]/(app)/settings/equipment/page.tsx",
	"src/app/[locale]/(app)/settings/export-operations/page.tsx",
	"src/app/[locale]/(app)/settings/export/export-settings-view.tsx",
	"src/app/[locale]/(app)/settings/export/history/[organizationId]/page.tsx",
	"src/app/[locale]/(app)/settings/export/history/[organizationId]/switch-organization-card.tsx",
	"src/app/[locale]/(app)/settings/export/page.tsx",
	"src/app/[locale]/(app)/settings/implementation-checklist/page.tsx",
	"src/app/[locale]/(app)/settings/import/[batchId]/page.tsx",
	"src/app/[locale]/(app)/settings/import/page.tsx",
	"src/app/[locale]/(app)/settings/kiosks/page.tsx",
	"src/app/[locale]/(app)/settings/locations/page.tsx",
	"src/app/[locale]/(app)/settings/my-data/page.tsx",
	"src/app/[locale]/(app)/settings/notification-channels/page.tsx",
	"src/app/[locale]/(app)/settings/notifications/page.tsx",
	"src/app/[locale]/(app)/settings/organization/page.tsx",
	"src/app/[locale]/(app)/settings/page.tsx",
	"src/app/[locale]/(app)/settings/payroll-access/page.tsx",
	"src/app/[locale]/(app)/settings/payroll-export/page.tsx",
	"src/app/[locale]/(app)/settings/payroll-readiness/page.tsx",
	"src/app/[locale]/(app)/settings/personnel-files/page.tsx",
	"src/app/[locale]/(app)/settings/position-capture/page.tsx",
	"src/app/[locale]/(app)/settings/position-stamps/page.tsx",
	"src/app/[locale]/(app)/settings/profile/page.tsx",
	"src/app/[locale]/(app)/settings/projects/page.tsx",
	"src/app/[locale]/(app)/settings/report-share-links/page.tsx",
	"src/app/[locale]/(app)/settings/roles/page.tsx",
	"src/app/[locale]/(app)/settings/scheduled-exports/page.tsx",
	"src/app/[locale]/(app)/settings/security/page.tsx",
	"src/app/[locale]/(app)/settings/shifts/page.tsx",
	"src/app/[locale]/(app)/settings/skills/page.tsx",
	"src/app/[locale]/(app)/settings/statistics/page.tsx",
	"src/app/[locale]/(app)/settings/surcharges/page.tsx",
	"src/app/[locale]/(app)/settings/teams/[teamId]/team-detail-page-client.tsx",
	"src/app/[locale]/(app)/settings/teams/page.tsx",
	"src/app/[locale]/(app)/settings/travel-expenses/page.tsx",
	"src/app/[locale]/(app)/settings/vacation/employees/[employeeId]/employee-allowance-edit-page-client.tsx",
	"src/app/[locale]/(app)/settings/vacation/employees/[employeeId]/severe-disability-page-client.tsx",
	"src/app/[locale]/(app)/settings/vacation/employees/employee-allowances-view.tsx",
	"src/app/[locale]/(app)/settings/vacation/employees/page.tsx",
	"src/app/[locale]/(app)/settings/vacation/page.tsx",
	"src/app/[locale]/(app)/settings/vacation/severe-disability/page.tsx",
	"src/app/[locale]/(app)/settings/vehicles/page.tsx",
	"src/app/[locale]/(app)/settings/wellness/page.tsx",
	"src/app/[locale]/(app)/settings/work-categories/page.tsx",
	"src/app/[locale]/(app)/settings/work-diagnostics/page.tsx",
	"src/app/[locale]/(app)/settings/work-policies/page.tsx",
	"src/app/[locale]/(app)/team/absences/page.tsx",
	"src/app/[locale]/(app)/team/driving-licence/[employee]/page.tsx",
	"src/app/[locale]/(app)/team/driving/page.tsx",
	"src/app/[locale]/(app)/team/loading.tsx",
	"src/app/[locale]/(app)/team/period-submissions/period-submissions-client.tsx",
	"src/app/[locale]/(app)/team/presence/[locationId]/location-presence-loading.tsx",
	"src/app/[locale]/(app)/team/presence/[locationId]/page.tsx",
	"src/app/[locale]/(app)/team/presence/location-presence-view.tsx",
	"src/app/[locale]/(app)/team/presence/location-selection.tsx",
	"src/app/[locale]/(app)/team/team-directory-feedback.tsx",
	"src/app/[locale]/(app)/team/team-directory-records.tsx",
	"src/app/[locale]/(app)/team/team-directory.tsx",
	"src/app/[locale]/(app)/time-tracking/page.tsx",
	"src/app/[locale]/(app)/time-tracking/regions.tsx",
	"src/app/[locale]/(app)/today/page.tsx",
	"src/app/[locale]/(app)/today/today-briefing.tsx",
	"src/app/[locale]/(app)/today/today-loading.tsx",
	"src/app/[locale]/(app)/today/today-workspace.tsx",
	"src/app/[locale]/(app)/travel-expenses/[claimId]/page.tsx",
	"src/app/[locale]/(app)/travel-expenses/finance/page.tsx",
	"src/app/[locale]/(app)/travel-expenses/page.tsx",
	"src/app/[locale]/(app)/travel-expenses/reports/[reportId]/page.tsx",
	"src/app/[locale]/(app)/works-council/page.tsx",
	"src/components/billable-time/billable-time-settings-loading.tsx",
	"src/components/billing/billing-page-client.tsx",
	"src/components/compliance-command-center/compliance-command-center-page.tsx",
	"src/components/driving-licence/page-scope.tsx",
	"src/components/driving-licence/role-tabs.tsx",
	"src/components/driving-licence/settings-tabs.tsx",
	"src/components/enterprise/api-key-detail-view.tsx",
	"src/components/equipment/equipment-employee-loading.tsx",
	"src/components/equipment/equipment-loading.tsx",
	"src/components/equipment/equipment-personal-loading.tsx",
	"src/components/organization-mfa/settings.tsx",
	"src/components/organization/organizations-page-client.tsx",
	"src/components/payroll/employee-balance-workspace.tsx",
	"src/components/payroll/payroll-closed-months-workspace.tsx",
	"src/components/payroll/payroll-workspace.tsx",
	"src/components/personnel-file/document-requests-workspace.tsx",
	"src/components/personnel-file/employee-file-workspace.tsx",
	"src/components/personnel-file/payslip-batches-scope.tsx",
	"src/components/personnel-file/personnel-files-workspace.tsx",
	"src/components/settings/contracts/contracts-hub-client.tsx",
	"src/components/settings/customer-management.tsx",
	"src/components/settings/enterprise/domains-branding-tabs.tsx",
	"src/components/settings/location-detail-skeleton.tsx",
	"src/components/settings/location-detail.tsx",
	"src/components/settings/location-management.tsx",
	"src/components/settings/project-task-management.tsx",
	"src/components/settings/settings-skeletons.tsx",
	"src/components/settings/settings-tabbed-page.tsx",
	"src/components/settings/skill-catalog-management.tsx",
	"src/components/settings/surcharge-management.tsx",
	"src/components/settings/travel-expense/travel-expense-settings-tabs.tsx",
	"src/components/settings/vacation/absence-settings-tabs.tsx",
	"src/components/settings/work-category/work-category-management.tsx",
	"src/components/settings/work-policy/work-policy-settings-tabs.tsx",
	"src/components/shells/neutral-page-loading.tsx",
	"src/components/shells/settings-content-loading.tsx",
	"src/components/travel-expenses/travel-expense-management.tsx",
	"src/components/works-council/works-council-dashboard.tsx",
];

/** Page roots that still center their content or bound it themselves. May only shrink (#2395). */
const SELF_SIZED_PAGE_FILES: readonly string[] = [
	"src/app/[locale]/(app)/calendar/page.tsx",
	"src/app/[locale]/(app)/page.tsx",
	"src/app/[locale]/(app)/payroll/payroll-failure-state.tsx",
	"src/app/[locale]/(app)/reports/page.tsx",
	"src/app/[locale]/(app)/reports/projects/page.tsx",
	"src/app/[locale]/(app)/settings/layout.tsx",
	"src/app/[locale]/(app)/team/absences/page.tsx",
	"src/app/[locale]/(app)/time-tracking/regions.tsx",
];

/** Suspended billing renders without the page chrome, as one centered notice. */
const CENTERED_BY_DESIGN: readonly string[] = [
	"src/app/[locale]/(app)/billing/suspended/page.tsx",
	"src/app/[locale]/(app)/billing/suspended/suspended-billing-content.tsx",
];

interface SourceFile {
	file: string;
	source: string;
}

function stripComments(source: string): string {
	// `/*` counts only after whitespace or an opening bracket, so "image/*" survives.
	return source.replace(/(^|[\s{(,;])\/\*[\s\S]*?\*\//g, "$1").replace(/^\s*\/\/.*$/gm, "");
}

const LEGACY_CLASS = /(?<![\w/.-])page-(?:frame-full|frame|measure)(?![\w-])/;
const LEGACY_OPTION = /(?<![\w.$-])measure\s*\??\s*:/;
const TABBED_PAGE_OR_SKELETON_TAG = /^(?:SettingsTabbedPage|SettingsPageSkeleton)$/;
const LEGACY_OPTION_ON_COMPONENT = /\smeasure(?=[\s=]|$)/;

/**
 * An element that passes the old option, or a shared settings piece that renders the
 * old frame because it neither opts in nor renders inside the caller's frame.
 */
function hasLegacyElement(source: string): boolean {
	return jsxElements(source).some(({ tag, attributes }) => {
		const ownAttributes = maskExpressions(attributes);
		if (LEGACY_OPTION_ON_COMPONENT.test(ownAttributes.replace(/"[^"]*"/g, '""'))) return true;
		return (
			TABBED_PAGE_OR_SKELETON_TAG.test(tag) &&
			!/\swidth="standard"/.test(ownAttributes) &&
			!(tag === "SettingsPageSkeleton" && /\sframed=\{false\}/.test(attributes))
		);
	});
}

function usesLegacyWidth({ source }: SourceFile): boolean {
	const code = stripComments(source);
	return LEGACY_CLASS.test(code) || LEGACY_OPTION.test(code) || hasLegacyElement(source);
}

/** Differences between a recorded list and the files that really need an entry. */
function compareWithList(actual: readonly string[], listed: readonly string[]) {
	return {
		unlisted: actual.filter((file) => !listed.includes(file)),
		stale: listed.filter((file) => !actual.includes(file)),
	};
}

function usedPageWidths(source: string): PageWidth[] {
	const matches = stripComments(source).matchAll(
		/(?<![\w/.-])page-(standard|wide|canvas)(?![\w-])/g,
	);
	return [...new Set([...matches].map((match) => match[1] as PageWidth))];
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

	return usedPageWidths(source).flatMap((width) => {
		if (routes.length === 0) {
			return width === "standard" ? [] : [`${file}: page-${width} outside an allowed route`];
		}
		return routes
			.filter((route) => widthOfRoute(route) !== width)
			.map((route) => `${file}: page-${width}, but ${route} is ${widthOfRoute(route)}`);
	});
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
	// Type arguments, as in `<Page<Tab> title="…">`, are part of the opening.
	const opening = /<([A-Za-z][\w.]*)(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>)?(?=[\s/>])/g;
	return [...code.matchAll(opening)].map((match) => {
		const start = match.index + match[0].length;
		let depth = 0;
		let isQuoted = false;
		let end = start;
		for (; end < code.length; end += 1) {
			const character = code[end];
			if (depth === 0 && character === '"') isQuoted = !isQuoted;
			if (isQuoted) continue;
			if (character === "{") depth += 1;
			else if (character === "}") depth -= 1;
			else if (character === ">" && depth === 0) break;
		}
		const attributes = code.slice(start, end);
		const classNameStart = maskExpressions(attributes).search(/(?<=\sclassName=)["{]/);
		const className =
			classNameStart < 0
				? ""
				: (attributes.slice(classNameStart).match(/^(?:"[^"]*"|\{[\s\S]*)/)?.[0] ?? "");
		return {
			tag: match[1],
			isReturned: /\breturn\s*\(?\s*(?:<>\s*)?$/.test(code.slice(0, match.index)),
			attributes,
			classes: toClasses(classNameValue(className)),
		};
	});
}

/** Blanks what is inside `{...}` values, so nested elements do not count. Keeps positions. */
function maskExpressions(attributes: string): string {
	let depth = 0;
	return attributes.replace(/[\s\S]/g, (character) => {
		if (character === "}") depth -= 1;
		const isNested = depth > 0;
		if (character === "{") depth += 1;
		return isNested ? " " : character;
	});
}

/** Cuts a `{...}` attribute value at its closing brace. */
function classNameValue(value: string): string {
	if (!value.startsWith("{")) return value;
	let depth = 0;
	for (let index = 0; index < value.length; index += 1) {
		if (value[index] === "{") depth += 1;
		if (value[index] === "}") depth -= 1;
		if (depth === 0) return value.slice(0, index + 1);
	}
	return value;
}

const BLOCK_TAG = /^(?:div|section|main|article|form|fieldset|Card|LoadingRegion)$/;
const OWN_MAX_WIDTH = /^(?:max-w-(?!full$|none$)|container$)/;
/** From the 56rem of the old narrow page. Smaller limits on a nested block bound its text. */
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
	return jsxElements(candidate.source).some(({ tag, isReturned, classes }) => {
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

describe("page width source guard", () => {
	it("finds the old widths only in the recorded files", () => {
		const actual = SOURCE_FILES.filter(usesLegacyWidth).map(({ file }) => file);

		expect(compareWithList(actual, LEGACY_WIDTH_FILES)).toEqual({ unlisted: [], stale: [] });
	});

	it("uses each new width only for the routes that have it", () => {
		expect(SOURCE_FILES.flatMap((file) => widthViolations(file, PAGE_DIRECTORIES))).toEqual([]);
	});

	it("keeps page roots from centering or bounding themselves", () => {
		const actual = SOURCE_FILES.filter(hasSelfSizedPageRoot).map(({ file }) => file);
		const listed = [...SELF_SIZED_PAGE_FILES, ...CENTERED_BY_DESIGN];

		expect(compareWithList(actual, listed)).toEqual({ unlisted: [], stale: [] });
	});

	it("lists only wide and canvas routes and components that exist, each with a reason", () => {
		const routes = PAGE_DIRECTORIES.map(toRoute);
		const entries = Object.entries({ ...WIDE_ROUTES, ...CANVAS_ROUTES });
		const wideComponents = SOURCE_FILES.filter(({ source }) =>
			usedPageWidths(source).some((width) => width !== "standard"),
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
		"<SettingsTabbedPage tabs={tabs} />",
		"<SettingsTabbedPage<HubTab> tabs={tabs} />",
		"<SettingsTabbedPage tabs={[{ panel: <SettingsPageSkeleton framed={false} /> }]} />",
		'<SettingsTabbedPage width="standard" measure tabs={tabs} />',
		'<SettingsPageSkeleton label="Loading" />',
		'<SettingsTabbedPage tabs={[{ panel: <Chart width="standard" /> }]} />',
		'const tabs = [{ value: "a", measure: true }];',
		'<input accept="image/*" /><div className="page-frame" />{/* note */}',
	])("reports an old width in %s", (source) => {
		expect(usesLegacyWidth(file(source))).toBe(true);
	});

	it.each([
		'<div className="page-standard" />',
		'import { payrollPdfPage } from "./page-frame";',
		"/** Used to be `page-frame`. */",
		"// page-measure\nmeasure();\nnew ResizeObserver(measure);",
		'<SettingsTabbedPage width="standard" tabs={tabs} />',
		'<SettingsTabbedPage<HubTab> width="standard" tabs={tabs} />',
		'<SettingsPageSkeleton label="Loading" framed={false} />',
		'<SettingsPageSkeleton width="standard" label="Loading measure settings" /><p>We measure time</p>',
	])("accepts %s", (source) => {
		expect(usesLegacyWidth(file(source))).toBe(false);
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
	])("reports a page root that sizes or centers itself in %s", (source) => {
		expect(hasSelfSizedPageRoot(routeFile("team/page.tsx", source))).toBe(true);
	});

	it.each([
		'return <div className="page-standard flex flex-1 flex-col gap-6" />;',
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
