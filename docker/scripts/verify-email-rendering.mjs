import path from "node:path";
import { pathToFileURL } from "node:url";

// Runs on Bun in the final image. react-email loads react-dom/server only when it renders, so a
// missing or mismatched react-dom shows up in no other check, only as emails that never leave (#2366).
export async function verifyEmailRendering(root) {
	const { createElement } = await import(Bun.resolveSync("react", root));
	const { Html, Text, render } = await import(Bun.resolveSync("react-email", root));
	const html = await render(createElement(Html, null, createElement(Text, null, "rendered")));
	if (!html.includes("rendered")) throw new Error(`Unexpected email: ${html.slice(0, 200)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await verifyEmailRendering(path.resolve(process.argv[2] ?? "."));
	console.log("Email rendering verified.");
}
