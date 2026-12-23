import { eq } from "drizzle-orm";
import { db } from "@/db";
import { organization } from "@/db/auth-schema";
import { organizationBranding } from "@/db/schema";
import { env } from "@/env";
import { HOSTED_DOMAIN } from "@/lib/hosted-domain";
import { ORGANIZATION_ALIAS_PREFIX } from "@/lib/organization/reserved-slugs";
import { getConfiguredProviders } from "@/lib/social-oauth";
import { getPlatformAuthConfig } from "./host-auth-config";
import {
	type AuthConfig,
	type OrganizationBranding,
	type SocialOAuthConfigured,
	type TurnstileConfig,
} from "./types";

const DEFAULT_SOCIAL_OAUTH_CONFIGURED: SocialOAuthConfigured = {
	google: false,
	github: false,
	linkedin: false,
	apple: false,
};

export type DomainHostClassification =
	| { type: "main"; hostname: string }
	| { type: "platformOrganization"; hostname: string; label: string; rootDomain: string }
	| { type: "unknownPlatform"; hostname: string; rootDomain: string }
	| { type: "customDomain"; hostname: string };

export interface PlatformOrganizationRecord {
	id: string;
	slug: string;
	name: string;
}

export interface PlatformDomainAuthContext {
	organizationId: string;
	organizationSlug: string;
	domain: string;
	canonicalDomain: string;
	isCanonical: boolean;
	authConfig: AuthConfig;
	branding: OrganizationBranding | null;
	socialOAuthConfigured: SocialOAuthConfigured;
	turnstile: TurnstileConfig;
}

export function normalizeDomainHost(host: string | null): string | null {
	if (!host) {
		return null;
	}

	const trimmed = host.trim().toLowerCase();
	if (!trimmed) {
		return null;
	}

	try {
		return new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`).hostname;
	} catch {
		return trimmed.split(":")[0] || null;
	}
}

export function getPlatformRootDomain(): string {
	return (
		normalizeDomainHost(env.PLATFORM_DOMAIN ?? env.MAIN_DOMAIN ?? HOSTED_DOMAIN) ?? HOSTED_DOMAIN
	);
}

/** Exact main origins configured by the operator, not by request headers. */
export function getConfiguredMainOrigins(): string[] {
	const origins = new Set<string>();
	for (const value of [env.APP_URL, env.BETTER_AUTH_URL, env.NEXT_PUBLIC_APP_URL]) {
		if (!value) continue;
		try {
			const url = new URL(value);
			if (
				(url.protocol === "https:" || url.protocol === "http:") &&
				!url.username &&
				!url.password &&
				!url.hostname.includes("*")
			) {
				origins.add(url.origin);
			}
		} catch {
			// Invalid deployment URLs must not broaden host or origin trust.
		}
	}
	return [...origins];
}

export function classifyDomainHost(host: string | null): DomainHostClassification | null {
	const hostname = normalizeDomainHost(host);
	if (!hostname) {
		return null;
	}

	const mainDomain = normalizeDomainHost(env.MAIN_DOMAIN ?? "localhost:3000");
	const platformRootDomain = getPlatformRootDomain();

	if (
		hostname === mainDomain ||
		hostname === platformRootDomain ||
		hostname === "localhost" ||
		getConfiguredMainOrigins().some((origin) => new URL(origin).hostname === hostname)
	) {
		return { type: "main", hostname };
	}

	const platformSuffix = `.${platformRootDomain}`;
	if (hostname.endsWith(platformSuffix)) {
		const label = hostname.slice(0, -platformSuffix.length);
		if (label && !label.includes(".")) {
			return { type: "platformOrganization", hostname, label, rootDomain: platformRootDomain };
		}

		return { type: "unknownPlatform", hostname, rootDomain: platformRootDomain };
	}

	if (hostname.endsWith(".localhost")) {
		return { type: "main", hostname };
	}

	return { type: "customDomain", hostname };
}

export function getPlatformOrganizationLabel(host: string | null): string | null {
	const classification = classifyDomainHost(host);
	return classification?.type === "platformOrganization" ? classification.label : null;
}

export function getPlatformOrganizationAliasLabel(organizationId: string): string {
	const bytes = new TextEncoder().encode(organizationId);
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

	return `${ORGANIZATION_ALIAS_PREFIX}${hex}`;
}

function getOrganizationIdFromAliasLabel(label: string): string | null {
	if (!label.startsWith(ORGANIZATION_ALIAS_PREFIX)) {
		return null;
	}

	const hex = label.slice(ORGANIZATION_ALIAS_PREFIX.length);
	if (!hex || hex.length % 2 !== 0 || /[^0-9a-f]/.test(hex)) {
		return null;
	}

	const bytes = new Uint8Array(hex.length / 2);
	for (let index = 0; index < hex.length; index += 2) {
		bytes[index / 2] = Number.parseInt(hex.slice(index, index + 2), 16);
	}

	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}

export async function resolvePlatformOrganization(
	label: string,
): Promise<PlatformOrganizationRecord | null> {
	const aliasOrganizationId = getOrganizationIdFromAliasLabel(label);
	if (aliasOrganizationId) {
		const [byId, bySlug] = await Promise.all([
			db.query.organization.findFirst({
				where: eq(organization.id, aliasOrganizationId),
				columns: { id: true, slug: true, name: true },
			}),
			db.query.organization.findFirst({
				where: eq(organization.slug, label),
				columns: { id: true, slug: true, name: true },
			}),
		]);

		return byId ?? bySlug ?? null;
	}

	const [bySlug, byId] = await Promise.all([
		db.query.organization.findFirst({
			where: eq(organization.slug, label),
			columns: { id: true, slug: true, name: true },
		}),
		db.query.organization.findFirst({
			where: eq(organization.id, label),
			columns: { id: true, slug: true, name: true },
		}),
	]);

	return byId ?? bySlug ?? null;
}

export function getCanonicalPlatformDomain(organizationSlug: string): string {
	return `${organizationSlug}.${getPlatformRootDomain()}`;
}

export async function getPlatformDomainConfig(
	host: string,
): Promise<PlatformDomainAuthContext | null> {
	const classification = classifyDomainHost(host);
	if (classification?.type !== "platformOrganization") {
		return null;
	}

	const organizationRecord = await resolvePlatformOrganization(classification.label);
	if (!organizationRecord) {
		return null;
	}

	const [brandingRecord, authConfig] = await Promise.all([
		db.query.organizationBranding.findFirst({
			where: eq(organizationBranding.organizationId, organizationRecord.id),
		}),
		getPlatformAuthConfig(organizationRecord.id),
	]);

	let branding: OrganizationBranding | null = null;
	if (brandingRecord) {
		branding = {
			logoUrl: brandingRecord.logoUrl,
			backgroundImageUrl: brandingRecord.backgroundImageUrl,
			appName: brandingRecord.appName,
			primaryColor: brandingRecord.primaryColor,
			accentColor: brandingRecord.accentColor,
		};
	}

	let socialOAuthConfigured: SocialOAuthConfigured = DEFAULT_SOCIAL_OAUTH_CONFIGURED;
	try {
		socialOAuthConfigured = await getConfiguredProviders(organizationRecord.id);
	} catch (error) {
		console.warn(`Failed to get social OAuth config for ${organizationRecord.id}:`, error);
	}

	const canonicalDomain = getCanonicalPlatformDomain(organizationRecord.slug);

	return {
		organizationId: organizationRecord.id,
		organizationSlug: organizationRecord.slug,
		domain: classification.hostname,
		canonicalDomain,
		isCanonical: classification.hostname === canonicalDomain,
		authConfig,
		branding,
		socialOAuthConfigured,
		turnstile: {
			enabled: false,
			siteKey: null,
			isEnterprise: false,
		},
	};
}
