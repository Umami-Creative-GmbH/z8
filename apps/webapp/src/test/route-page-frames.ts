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

export interface RenderedPage {
	frames: PageFrame[];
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

/** What one component contributes, and the components it renders. */
interface RenderedComponent extends RenderedPage {
	renders: Component[];
}

/**
 * Pages share most of their components, so each one is read once per reader. The
 * sources behind a reader must not change while it is in use.
 */
interface ReaderCache {
	code: Map<string, string>;
	declared: Map<string, Component | undefined>;
	rendered: Map<string, RenderedComponent>;
}

const caches = new WeakMap<ReadSource, ReaderCache>();

function cacheOf(read: ReadSource): ReaderCache {
	let cache = caches.get(read);
	if (!cache) {
		cache = { code: new Map(), declared: new Map(), rendered: new Map() };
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

function renderedComponent({ file, name }: Component, read: ReadSource): RenderedComponent {
	const body = withoutFallbacks(declarationOf(codeOf(file, read), name) ?? "");
	const tags = [...body.matchAll(/<([A-Za-z][\w.]*)(?=[\s/><])/g)]
		// `<` directly after a name opens type arguments, as in `useState<Tab>`.
		.filter((match) => !/[\w$)\]]/.test(body[match.index - 1] ?? ""))
		.map((match) => match[1]);
	const helpers = [...body.matchAll(/\brender[A-Z]\w*(?=\()/g)].map(([helper]) => helper);
	const rendered = [...tags.filter((tag) => /^[A-Z]/.test(tag)), ...helpers]
		.filter((tag) => !TRANSPARENT_TAGS.has(tag) && tag !== name)
		.map((tag) => ({ file, name: tag }));

	return {
		frames: pageWidthsIn(body).map((width) => ({ width, file })),
		hasContent: tags.some((tag) => /^[a-z]/.test(tag)),
		redirects: /\b(?:\w*R|r)edirect\w*\(/.test(body),
		renders: [...rendered, ...dynamicImports(body, file, read)],
	};
}

/** What a component, by default the file's default export, renders once its fallbacks are gone. */
export function renderedPage(
	entry: string,
	read: ReadSource,
	componentName = "default",
): RenderedPage {
	const page: RenderedPage = { frames: [], hasContent: false, redirects: false };
	const seen = new Set<string>();
	const queue: Component[] = [{ file: entry, name: componentName }];

	for (let next = queue.pop(); next; next = queue.pop()) {
		const component = findComponent(next, read);
		if (!component) {
			page.hasContent = true;
			continue;
		}
		const key = keyOf(component);
		if (seen.has(key)) continue;
		seen.add(key);

		const own = memoized(cacheOf(read).rendered, key, () => renderedComponent(component, read));
		page.frames.push(...own.frames);
		page.hasContent ||= own.hasContent;
		page.redirects ||= own.redirects;
		queue.push(...own.renders);
	}
	return page;
}
