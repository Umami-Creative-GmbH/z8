"use server";

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { organization } from "@/db/auth-schema";
import { getRequestSession } from "@/lib/auth/request-session";
import { isReservedOrganizationSlug } from "@/lib/organization/reserved-slugs";

async function isSlugUnavailable(slug: string): Promise<boolean> {
	if (isReservedOrganizationSlug(slug)) return true;
	const existingOrg = await db.query.organization.findFirst({
		where: eq(organization.slug, slug),
	});
	return !!existingOrg;
}

/**
 * Check if an organization slug is available (neither reserved nor already taken)
 */
export async function checkSlugAvailability(slug: string): Promise<boolean> {
	const session = await getRequestSession();
	if (!session?.user) {
		throw new Error("Unauthorized");
	}

	return !(await isSlugUnavailable(slug));
}

/**
 * Generate a unique slug based on a name
 * If the base slug is reserved or taken, appends numbers until unique
 */
export async function generateUniqueSlug(baseName: string): Promise<string> {
	const session = await getRequestSession();
	if (!session?.user) {
		throw new Error("Unauthorized");
	}

	const baseSlug = baseName
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		// Every "orgid-…" slug is reserved, so appending a number would never free it.
		.replace(/^orgid(?=-|$)/, "org-id");

	let slug = baseSlug;
	let counter = 2;

	while (await isSlugUnavailable(slug)) {
		slug = `${baseSlug}-${counter}`;
		counter++;
	}

	return slug;
}
