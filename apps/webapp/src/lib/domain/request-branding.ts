import "server-only";
import { and, eq } from "drizzle-orm";
import { cache } from "react";
import { db } from "@/db";
import { organizationBranding, organizationDomain } from "@/db/schema";
import { createLogger } from "@/lib/logger";
import type { BrandColors } from "./brand-colors";
import { classifyDomainHost, resolvePlatformOrganization } from "./platform-domain";

const logger = createLogger("request-branding");

const brandColorColumns = {
	primaryColor: organizationBranding.primaryColor,
	accentColor: organizationBranding.accentColor,
};

/**
 * Brand colors of the organization that owns the host, not of the active organization.
 * Reads only the colors: the sign-in configuration loaders also query SSO and OAuth settings.
 * A failed lookup falls back to the default theme, because colors must never break a page.
 */
export const getHostBrandColors = cache(
	async (host: string | null): Promise<BrandColors | null> => {
		const classification = classifyDomainHost(host);
		try {
			if (classification?.type === "customDomain") {
				const [colors] = await db
					.select(brandColorColumns)
					.from(organizationDomain)
					.innerJoin(
						organizationBranding,
						eq(organizationBranding.organizationId, organizationDomain.organizationId),
					)
					.where(
						and(
							eq(organizationDomain.domain, classification.hostname),
							eq(organizationDomain.domainVerified, true),
						),
					)
					.limit(1);
				return colors ?? null;
			}
			if (classification?.type === "platformOrganization") {
				const organization = await resolvePlatformOrganization(classification.label);
				if (!organization) return null;
				const [colors] = await db
					.select(brandColorColumns)
					.from(organizationBranding)
					.where(eq(organizationBranding.organizationId, organization.id))
					.limit(1);
				return colors ?? null;
			}
		} catch (error) {
			logger.warn({ error }, "Brand color lookup failed; using the default theme");
		}
		return null;
	},
);
