/**
 * Organization slugs become hosts (`<slug>.<platform domain>`), next to the
 * platform's own service hosts. These names belong to the platform (#2357).
 */
const RESERVED_ORGANIZATION_SLUGS: ReadonlySet<string> = new Set([
	"www",
	"docs",
	"argocd",
	"ui",
	"app",
	"api",
	"admin",
	"auth",
	"login",
	"mail",
	"smtp",
	"status",
	"staging",
	"telemetry",
	"insights",
	"compliance",
	"cdn",
	"assets",
]);

/** Labels of organization alias hosts; see `getPlatformOrganizationAliasLabel`. */
export const ORGANIZATION_ALIAS_PREFIX = "orgid-";

/** Whether the platform keeps this slug for itself, in any letter case. */
export function isReservedOrganizationSlug(slug: string): boolean {
	const label = slug.trim().toLowerCase();
	return RESERVED_ORGANIZATION_SLUGS.has(label) || label.startsWith(ORGANIZATION_ALIAS_PREFIX);
}
