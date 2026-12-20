// PROTOTYPE (#2308) — Throwaway Bun 1.5.0 + Node dual-runtime worker preload.
//
// Plain Node and Bun resolve `server-only` to `index.js`, which throws because
// neither sets the `react-server` export condition. Adding `--conditions=react-server`
// globally switches `react` to its server build (removing `useState`) and breaks
// React Email rendering.
//
// Under Bun: registers a runtime `Bun.plugin` via `bun --preload` before the
// entry's static import graph is evaluated. Intercepts both ESM `import` and CJS
// `require` via `onResolve` (bare specifier) plus `onLoad` fallback on the
// resolved `server-only/index.js` path.
// Under Node: keeps the existing `node:module.registerHooks` behavior for
// dual-runtime parity during phased rollout.

if (typeof Bun !== "undefined" && typeof Bun.plugin === "function") {
	Bun.plugin({
		name: "z8-prototype-server-only-preload",
		setup(build) {
			build.onResolve({ filter: /^server-only$/ }, () => ({
				path: "server-only",
				namespace: "z8-server-only",
			}));
			build.onLoad({ filter: /.*/, namespace: "z8-server-only" }, () => ({
				contents: "export {};\n",
				loader: "js",
			}));
			// Fallback in case CJS require() or symlink resolution bypasses bare-specifier onResolve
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
