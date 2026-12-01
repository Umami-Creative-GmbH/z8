import "server-only";
import { resolvePublicRequestOrigin } from "./request-origin";

/**
 * Whether a browser write came from this deployment's own pages: its `Origin`
 * names the public origin the request was routed to. Never compare it with
 * `request.url`: behind a reverse proxy that is Next's listening address
 * (`http://localhost:3000`), so every genuine upload would be refused.
 */
export async function isSameOriginRequest(
	request: Pick<Request, "headers" | "url">,
): Promise<boolean> {
	const origin = request.headers.get("origin");
	if (!origin) return false;
	try {
		return origin === (await resolvePublicRequestOrigin(request));
	} catch {
		return false;
	}
}
