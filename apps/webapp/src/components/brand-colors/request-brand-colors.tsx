import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { getHostBrandColors } from "@/lib/domain/request-branding";
import { BrandColors } from "./brand-colors";

async function HostBrandColors() {
	// Prefetch renders stop here. Otherwise Next aborts their query later, and the lookup's
	// error handling would log that as a database failure.
	await connection();
	const requestHeaders = await headers();
	return <BrandColors branding={await getHostBrandColors(requestHeaders.get("host"))} />;
}

/**
 * Colors the page for the organization that owns the request's host. Render it beside the page
 * content: its own boundary keeps the surrounding shell static.
 */
export function RequestBrandColors() {
	return (
		<Suspense fallback={null}>
			<HostBrandColors />
		</Suspense>
	);
}
