import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { loadRscServerRenderer, reactServerBuildPath } from "./rsc-server-renderer";

const require = createRequire(import.meta.url);

async function text(stream: ReadableStream): Promise<string> {
	return new Response(stream).text();
}

describe("loadRscServerRenderer", () => {
	it("renders through React's server build, on Node and on Bun", async () => {
		const serverReact = require(reactServerBuildPath()) as typeof import("react");
		const { renderToReadableStream } = loadRscServerRenderer();

		async function Greeting() {
			return serverReact.createElement("p", { "data-testid": "greeting" }, "Rendered on the server");
		}

		const payload = await text(
			renderToReadableStream(serverReact.createElement("main", null, serverReact.createElement(Greeting)), {}),
		);

		expect(payload).toContain('"main"');
		expect(payload).toContain("Rendered on the server");
	});

	it("leaves the client React build in place for every other module", () => {
		loadRscServerRenderer();

		const clientReact = require("react") as typeof import("react");
		expect(clientReact).not.toBe(require(reactServerBuildPath()));
		expect(typeof clientReact.useState).toBe("function");
	});
});
