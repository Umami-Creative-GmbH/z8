import { posix } from "node:path";

/**
 * Follows the components a page renders and collects the page widths of the loaded
 * page. It reads source text: function and const components at the top level of a
 * file, their JSX tags, `render…()` helpers and dynamic imports. Anything it cannot
 * follow counts as content, so a page is never taken for a redirect by mistake.
 */

export type PageWidth = "standard" | "wide" | "canvas";

export interface PageFrame {
	width: PageWidth;
	/** Where the width class is written. */
	file: string;
}

/** A Suspense boundary, or another component that takes a `fallback`. */
export interface FallbackFrames {
	/** Where the fallback is written. */
	file: string;
	frames: PageFrame[];
	/** Whether it stands in for content that brings the page width. */
	replacesFrame: boolean;
}

export interface RenderedPage {
	frames: PageFrame[];
	/** Files that put a page width inside another one, once loaded or in a fallback. */
	nested: string[];
	/** Files that render `AppErrorState` without a page width, which centers it. */
	centeredErrors: string[];
	fallbacks: FallbackFrames[];
	/** Whether the page renders anything itself. A page that only redirects does not. */
	hasContent: boolean;
	redirects: boolean;
}

/** Returns a file's source, or undefined when there is no such file. */
export type ReadSource = (file: string) => string | undefined;

interface Component {
	file: string;
	name: string;
}

/** A component where it is rendered. */
interface Call extends Component {
	/** Its props switch off the page width it would bring. */
	isUnframed: boolean;
	/** The components in its children and props. */
	contains: Call[];
	/** Page widths written in its children and props. */
	containedWidths: PageWidth[];
	/** Whether it passes on the `children` of the component around it. */
	passesChildren: boolean;
}

/** What an element with a page width class holds. */
type Scope = Pick<Call, "contains" | "containedWidths" | "passesChildren">;

/** What one component contributes, and the components it renders. */
interface RenderedComponent {
	frames: PageFrame[];
	hasContent: boolean;
	redirects: boolean;
	calls: Call[];
	scopes: Scope[];
	centersError: boolean;
	fallbacks: { fallback: Scope; content: Scope }[];
}

/**
 * Pages share most of their components, so each one is read once per reader. The
 * sources behind a reader must not change while it is in use.
 */
interface ReaderCache {
	code: Map<string, string>;
	declared: Map<string, Component | undefined>;
	rendered: Map<string, RenderedComponent>;
	pages: Map<string, RenderedPage>;
}

const caches = new WeakMap<ReadSource, ReaderCache>();

function cacheOf(read: ReadSource): ReaderCache {
	let cache = caches.get(read);
	if (!cache) {
		cache = { code: new Map(), declared: new Map(), rendered: new Map(), pages: new Map() };
		caches.set(read, cache);
	}
	return cache;
}

function memoized<Value>(values: Map<string, Value>, key: string, compute: () => Value): Value {
	if (!values.has(key)) values.set(key, compute());
	return values.get(key) as Value;
}

const keyOf = ({ file, name }: Component) => `${file}#${name}`;

/** A file's source without comments, empty when there is no such file. */
const codeOf = (file: string, read: ReadSource) =>
	memoized(cacheOf(read).code, file, () => stripComments(read(file) ?? ""));

const PAGE_WIDTH_CLASS = /(?<![\w/.-])page-(standard|wide|canvas)(?![\w-])/g;
/** They render only their children, whose tags are followed anyway. */
const TRANSPARENT_TAGS = new Set(["Suspense", "Fragment"]);

export function stripComments(source: string): string {
	// `/*` counts only after whitespace or an opening bracket, so "image/*" survives.
	return source.replace(/(^|[\s{(,;])\/\*[\s\S]*?\*\//g, "$1").replace(/^\s*\/\/.*$/gm, "");
}

/** Every page width class written in a source, without those in comments. */
export function pageWidthsIn(source: string): PageWidth[] {
	const matches = stripComments(source).matchAll(PAGE_WIDTH_CLASS);
	return [...new Set([...matches].map((match) => match[1] as PageWidth))];
}

export interface JsxTag {
	tag: string;
	attributes: string;
	/** Where the opening tag starts, and where the element ends with its closing tag. */
	start: number;
	contentStart: number;
	end: number;
}

/** Blanks what is inside `{...}` values, so nested elements do not count. Keeps positions. */
export function maskExpressions(attributes: string): string {
	let depth = 0;
	return attributes.replace(/[\s\S]/g, (character) => {
		if (character === "}") depth -= 1;
		const isNested = depth > 0;
		if (character === "{") depth += 1;
		return isNested ? " " : character;
	});
}

/** Cuts a `{...}` attribute value at its closing brace. */
function bracedValue(value: string): string {
	if (!value.startsWith("{")) return value;
	let depth = 0;
	for (let index = 0; index < value.length; index += 1) {
		if (value[index] === "{") depth += 1;
		if (value[index] === "}") depth -= 1;
		if (depth === 0) return value.slice(0, index + 1);
	}
	return value;
}

/** The value of an element's own attribute with its quotes or braces, or an empty string. */
export function attributeValue(attributes: string, name: string): string {
	const start = maskExpressions(attributes).search(new RegExp(`(?<=\\s${name}=)["{]`));
	if (start < 0) return "";
	return bracedValue(attributes.slice(start).match(/^(?:"[^"]*"|\{[\s\S]*)/)?.[0] ?? "");
}

/** Every JSX element of a source without comments, in the order they open. */
export function jsxTags(code: string): JsxTag[] {
	// Type arguments, as in `<Page<Tab> title="…">`, are part of the opening. `<` directly
	// after a name opens type arguments itself, as in `useState<Tab>`.
	const opening = /(?<![\w$)\]])<([A-Za-z][\w.]*)(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>)?(?=[\s/>])/g;
	const tags = [...code.matchAll(opening)].map((match) => {
		const attributesStart = match.index + match[0].length;
		let depth = 0;
		let isQuoted = false;
		let end = attributesStart;
		for (; end < code.length; end += 1) {
			const character = code[end];
			if (depth === 0 && character === '"') isQuoted = !isQuoted;
			if (isQuoted) continue;
			if (character === "{") depth += 1;
			else if (character === "}") depth -= 1;
			else if (character === ">" && depth === 0) break;
		}
		const contentStart = Math.min(end + 1, code.length);
		return {
			tag: match[1],
			attributes: code.slice(attributesStart, end),
			start: match.index,
			contentStart,
			end: contentStart,
		};
	});

	// Closing tags end the last element of their name that is still open.
	const open = new Map<string, JsxTag[]>();
	const closings = [...code.matchAll(/<\/([A-Za-z][\w.]*)\s*>/g)];
	let next = 0;
	for (const closing of closings) {
		for (; next < tags.length && tags[next].start < closing.index; next += 1) {
			const element = tags[next];
			if (element.attributes.trimEnd().endsWith("/")) continue;
			open.set(element.tag, [...(open.get(element.tag) ?? []), element]);
		}
		const element = open.get(closing[1])?.pop();
		if (element) element.end = closing.index + closing[0].length;
	}
	return tags;
}

/** Drops `fallback={…}`: a loading state does not prove how wide the loaded page is. */
function withoutFallbacks(source: string): string {
	let result = source;
	for (let start = result.search(/\sfallback=\{/); start >= 0;) {
		let depth = 0;
		let end = result.indexOf("{", start);
		do {
			if (result[end] === "{") depth += 1;
			if (result[end] === "}") depth -= 1;
			end += 1;
		} while (depth > 0 && end < result.length);
		result = result.slice(0, start) + result.slice(end);
		start = result.search(/\sfallback=\{/);
	}
	return result;
}

/** A top-level component, up to the line that closes it at the left margin. */
function declarationOf(source: string, name: string): string | undefined {
	const start = `^(?:export\\s+)?(?:default\\s+)?`;
	return (
		source.match(new RegExp(`${start}(?:async\\s+)?function\\s+${name}\\b[\\s\\S]*?^\\}$`, "m")) ??
		source.match(new RegExp(`${start}const\\s+${name}\\b[^\\n]*;$`, "m")) ??
		source.match(new RegExp(`${start}const\\s+${name}\\b[\\s\\S]*?^[\\])}]+;?$`, "m"))
	)?.[0];
}

function resolveModule(specifier: string, from: string, read: ReadSource): string | undefined {
	const base = specifier.startsWith("@/")
		? `src/${specifier.slice(2)}`
		: specifier.startsWith(".")
			? posix.join(posix.dirname(from), specifier)
			: undefined;
	if (!base) return undefined;
	return ["", ".tsx", ".ts", "/index.tsx", "/index.ts"]
		.map((suffix) => base + suffix)
		.find((file) => /\.tsx?$/.test(file) && read(file) !== undefined);
}

/** The file and original name behind a name that a file imports or re-exports. */
function importedComponent(
	{ file, name }: Component,
	keyword: "import" | "export",
	read: ReadSource,
): Component | undefined {
	const source = codeOf(file, read);
	const statements = source.matchAll(
		new RegExp(`^${keyword}\\s+(?!type\\b)([^;"']*?)\\s*from\\s*["']([^"']+)["']`, "gm"),
	);
	for (const [, clause, specifier] of statements) {
		const target = resolveModule(specifier, file, read);
		if (!target) continue;
		if (keyword === "export" && clause.trim() === "*") {
			const found = findComponent({ file: target, name }, read);
			if (found) return found;
			continue;
		}
		if (new RegExp(`^${name}\\b`).test(clause)) return { file: target, name: "default" };
		for (const entry of clause.match(/\{([^}]*)\}/)?.[1].split(",") ?? []) {
			const [original, alias = original] = entry.trim().split(/\s+as\s+/);
			if (alias === name) return { file: target, name: original };
		}
	}
	return undefined;
}

/** Where a component is declared, following default exports, imports and re-exports. */
function findComponent(component: Component, read: ReadSource): Component | undefined {
	return memoized(cacheOf(read).declared, keyOf(component), () =>
		declaredComponent(component, read),
	);
}

function declaredComponent(component: Component, read: ReadSource): Component | undefined {
	const { file, name } = component;
	const source = codeOf(file, read);
	if (name === "default") {
		const local = source.match(
			/^export\s+default\s+(?:(?:async\s+)?function\s+)?([A-Za-z_$][\w$]*)/m,
		)?.[1];
		if (local) return findComponent({ file, name: local }, read);
	} else if (declarationOf(source, name)) {
		return component;
	}
	const imported =
		importedComponent(component, "import", read) ?? importedComponent(component, "export", read);
	return imported && findComponent(imported, read);
}

function dynamicImports(body: string, file: string, read: ReadSource): Component[] {
	const calls = body.matchAll(
		/\bimport\(\s*["']([^"']+)["']\s*,?\s*\)(?:\s*\.then\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*(?:\(\{\s*default:\s*)?\2\.(\w+))?/g,
	);
	return [...calls].flatMap(([, specifier, , name = "default"]) => {
		const target = resolveModule(specifier, file, read);
		return target ? [{ file: target, name }] : [];
	});
}

const HOLDS_CHILDREN = /\bchildren\b|\.panel\b/;

/**
 * Shared components that bring a page width only with, or without, one of their props.
 * A width passed as `frame` replaces the component's own and counts where it is written.
 */
function isUnframedCall({ tag, attributes }: JsxTag): boolean {
	if (pageWidthsIn(attributeValue(attributes, "frame")).length > 0) return true;
	if (tag === "SettingsPageSkeleton") return attributeValue(attributes, "framed") === "{false}";
	return tag === "AppErrorState" && attributeValue(attributes, "width") !== '"standard"';
}

function renderedComponent({ file, name }: Component, read: ReadSource): RenderedComponent {
	const declaration = declarationOf(codeOf(file, read), name) ?? "";
	const loaded = withoutFallbacks(declaration);
	const tags = jsxTags(declaration);
	const isComponent = ({ tag }: JsxTag) =>
		/^[A-Z]/.test(tag) && !TRANSPARENT_TAGS.has(tag) && tag !== name;

	/** The calls and widths between two positions, with the element `own` itself left out. */
	const scopeOf = (start: number, end: number, own?: JsxTag): Scope => {
		const text = declaration.slice(start, end);
		const ownWidths = own
			? ["className", "frame"].map((prop) => attributeValue(own.attributes, prop))
			: [];
		return {
			contains: callsIn(start, end, (tag) => tag !== own),
			containedWidths: pageWidthsIn(
				ownWidths.reduce((rest, value) => rest.replace(value, ""), text),
			),
			passesChildren: HOLDS_CHILDREN.test(text),
		};
	};
	const callsIn = (
		start: number,
		end: number,
		accepts: (position: JsxTag | { start: number }) => boolean,
	): Call[] => [
		...tags
			.filter((tag) => tag.start >= start && tag.start < end && isComponent(tag) && accepts(tag))
			.map((tag) => ({
				file,
				name: tag.tag,
				isUnframed: isUnframedCall(tag),
				...scopeOf(tag.start, tag.end, tag),
			})),
		...[...declaration.slice(start, end).matchAll(/\brender[A-Z]\w*(?=\()/g)]
			.filter((match) => accepts({ start: start + match.index }))
			.map(([helper]) => ({
				file,
				name: helper,
				isUnframed: false,
				contains: [],
				containedWidths: [],
				passesChildren: false,
			})),
	];

	const fallbacks = tags.flatMap((tag) => {
		const value = attributeValue(tag.attributes, "fallback");
		if (!value) return [];
		const start = declaration.indexOf(value, tag.start);
		return [{ tag, start, end: start + value.length }];
	});
	const isLoaded = ({ start }: { start: number }) =>
		!fallbacks.some((fallback) => start >= fallback.start && start < fallback.end);
	const loadedTags = tags.filter(isLoaded);

	return {
		frames: pageWidthsIn(loaded).map((width) => ({ width, file })),
		hasContent: loadedTags.some(({ tag }) => /^[a-z]/.test(tag)),
		redirects: /\b(?:\w*R|r)edirect\w*\(/.test(loaded),
		calls: [
			...callsIn(0, declaration.length, isLoaded),
			...dynamicImports(loaded, file, read).map((target) => ({
				...target,
				isUnframed: false,
				contains: [],
				containedWidths: [],
				passesChildren: false,
			})),
		],
		scopes: tags
			.filter((tag) => pageWidthsIn(attributeValue(tag.attributes, "className")).length > 0)
			.map((tag) => scopeOf(tag.start, tag.end, tag)),
		centersError: tags.some((tag) => tag.tag === "AppErrorState" && isUnframedCall(tag)),
		fallbacks: fallbacks.map(({ tag, start, end }) => ({
			fallback: scopeOf(start, end),
			content: scopeOf(tag.contentStart, tag.end),
		})),
	};
}

/** The page widths that some calls bring once loaded. */
function framesOf({ contains, containedWidths }: Scope, file: string, read: ReadSource) {
	return [
		...containedWidths.map((width) => ({ width, file })),
		...contains
			.filter((call) => !call.isUnframed)
			.flatMap((call) => renderedPage(call.file, read, call.name).frames),
	];
}

/** Whether a component puts its children, or the panels it is given, inside a page width. */
function framesChildren(component: Component, read: ReadSource, seen = new Set<string>()): boolean {
	const declared = findComponent(component, read);
	if (!declared || seen.has(keyOf(declared))) return false;
	seen.add(keyOf(declared));
	const { scopes, calls } = componentOf(declared, read);
	return (
		scopes.some((scope) => scope.passesChildren) ||
		calls.some((call) => call.passesChildren && framesChildren(call, read, seen))
	);
}

const componentOf = (component: Component, read: ReadSource) =>
	memoized(cacheOf(read).rendered, keyOf(component), () => renderedComponent(component, read));

/** What a component, by default the file's default export, renders. */
export function renderedPage(
	entry: string,
	read: ReadSource,
	componentName = "default",
): RenderedPage {
	return memoized(cacheOf(read).pages, `${entry}#${componentName}`, () =>
		renderPage({ file: entry, name: componentName }, read),
	);
}

function renderPage(entry: Component, read: ReadSource): RenderedPage {
	const page: RenderedPage = {
		frames: [],
		nested: [],
		centeredErrors: [],
		fallbacks: [],
		hasContent: false,
		redirects: false,
	};
	// A component may render itself through others; the entry then counts as empty meanwhile.
	cacheOf(read).pages.set(keyOf(entry), page);
	const seen = new Set<string>();
	const queue: Component[] = [entry];

	for (let next = queue.pop(); next; next = queue.pop()) {
		const component = findComponent(next, read);
		if (!component) {
			page.hasContent = true;
			continue;
		}
		const key = keyOf(component);
		if (seen.has(key)) continue;
		seen.add(key);

		const { file } = component;
		const own = componentOf(component, read);
		page.frames.push(...own.frames);
		page.hasContent ||= own.hasContent;
		page.redirects ||= own.redirects;
		if (own.centersError) page.centeredErrors.push(file);
		const framed = [...own.scopes, ...own.calls.filter((call) => framesChildren(call, read))];
		if (framed.some((scope) => framesOf(scope, file, read).length > 0)) page.nested.push(file);
		for (const { fallback } of own.fallbacks) {
			if (
				fallback.contains.some(
					(call) => framesChildren(call, read) && framesOf(call, file, read).length > 0,
				)
			)
				page.nested.push(file);
			for (const call of fallback.contains.filter(({ isUnframed }) => !isUnframed)) {
				const loading = renderedPage(call.file, read, call.name);
				page.nested.push(...loading.nested);
				page.centeredErrors.push(...loading.centeredErrors);
			}
		}
		page.fallbacks.push(
			...own.fallbacks.map(({ fallback, content }) => ({
				file,
				frames: framesOf(fallback, file, read),
				replacesFrame: framesOf(content, file, read).length > 0,
			})),
		);
		if (own.calls.some((call) => call.isUnframed)) page.hasContent = true;
		queue.push(...own.calls.filter((call) => !call.isUnframed));
	}
	return page;
}
