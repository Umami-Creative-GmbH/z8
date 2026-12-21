// Preloaded before the worker entry and the operational scripts:
// `bun --preload ./src/worker-preload.mjs src/worker.ts`, or under Node
// `node --import ./src/worker-preload.mjs`.
//
// Plain Node and Bun resolve `server-only` to a module that always throws, because only
// React Server Component bundlers set the `react-server` export condition. The worker is a
// server process, so `server-only` loads as the empty module Next.js server bundles see.
// Adding the condition globally would also switch React to its server build and break
// email rendering. A preload also covers the entry's static import graph, which ESM
// resolves before any code in `worker.ts` runs.
//
// Bun has no `node:module.registerHooks`, so it gets a runtime plugin instead (#2308).

if (typeof Bun !== "undefined" && typeof Bun.plugin === "function") {
	Bun.plugin({
		name: "z8-server-only",
		setup(build) {
			// Bare `import "server-only"` and `import("server-only")`.
			build.onResolve({ filter: /^server-only$/ }, () => ({
				path: "server-only",
				namespace: "z8-server-only",
			}));
			build.onLoad({ filter: /.*/, namespace: "z8-server-only" }, () => ({
				contents: "export {};\n",
				loader: "js",
			}));
			// `require("server-only")` resolves to the package file without passing onResolve.
			build.onLoad({ filter: /[/\\]server-only[/\\]index\.js$/ }, () => ({
				contents: "module.exports = {};\n",
				loader: "js",
			}));
		},
	});
} else {
	const { registerHooks } = await import("node:module");
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier !== "server-only") {
				return nextResolve(specifier, context);
			}
			return nextResolve(specifier, {
				...context,
				conditions: [...(context.conditions ?? []), "react-server"],
			});
		},
	});
}
