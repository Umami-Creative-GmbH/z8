import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { ReactNode } from "react";

const require = createRequire(import.meta.url);
const RSC_SERVER_BUILD =
	"next/dist/compiled/react-server-dom-webpack/cjs/react-server-dom-webpack-server.node.production.js";

type RscServerRenderer = {
	renderToReadableStream: (
		children: ReactNode,
		manifest: object,
		options?: { onError: (error: unknown) => string },
	) => ReadableStream;
};

/** React's `react-server` build: what `react` is to the RSC renderer under Next's `react-server` condition. */
export function reactServerBuildPath(): string {
	return join(dirname(require.resolve("react/package.json")), "cjs/react.react-server.production.js");
}

/**
 * Loads Next's RSC server renderer so that its own `require("react")` gets React's server build,
 * as under Next's `react-server` export condition, while every other module keeps client React.
 *
 * Works on Node and Bun alike (Bun has no `node:module` `registerHooks`): for the one synchronous
 * require of the renderer, the CommonJS cache entry of the `react` the renderer resolves answers
 * with the server build; the previous entry is restored before returning.
 */
export function loadRscServerRenderer(): RscServerRenderer {
	const rendererPath = require.resolve(RSC_SERVER_BUILD);
	const cached = require.cache[rendererPath];
	if (cached) return cached.exports as RscServerRenderer;

	const reactPath = require.resolve("react", { paths: [dirname(rendererPath)] });
	const serverReact = require(reactServerBuildPath()) as unknown;
	const previous = require.cache[reactPath];
	require.cache[reactPath] = {
		id: reactPath,
		filename: reactPath,
		path: dirname(reactPath),
		loaded: true,
		exports: serverReact,
		children: [],
		paths: [],
	} as unknown as NodeJS.Module;
	try {
		return require(rendererPath) as RscServerRenderer;
	} finally {
		if (previous) require.cache[reactPath] = previous;
		else delete require.cache[reactPath];
	}
}
