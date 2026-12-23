import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { passkey } from "@better-auth/passkey";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth/minimal";
import { nextCookies } from "better-auth/next-js";
import { admin } from "better-auth/plugins/admin";
import { bearer } from "better-auth/plugins/bearer";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/auth-schema";
import { env } from "@/env";
import { accountBanPlugin } from "@/lib/auth/account-ban";
import {
	authMutationCoordinationPlugin,
	createCoordinatedOrganizationHooks,
	handleCoordinatedAuthRequest,
} from "@/lib/auth/auth-mutation-coordination";
import {
	AUTH_ORGANIZATION_SCHEMA,
	AUTH_SSO_DOMAIN_VERIFICATION,
	AUTH_USER_ADDITIONAL_FIELDS,
} from "@/lib/auth/auth-schema-options";
import {
	getSCIMCredentialHashSecret,
	resolveAuthSecrets,
} from "@/lib/auth/auth-secrets";
import {
	captureAuthTransactions,
	runCoordinatedAuthMutation,
} from "@/lib/auth/auth-transaction";
import { createGuardedAuthSecondaryStorage } from "@/lib/auth/guarded-secondary-storage";
import {
	joinOnAcceptedInvitation,
	joinOnAddedMember,
} from "@/lib/auth/organization-joining-hooks";
import { rejectOrganizationSsoApprovalUpdate } from "@/lib/auth/organization-sso-approval-update-guard";
import { rejectOrganizationTimezoneUpdate } from "@/lib/auth/organization-timezone-update-guard";
import { passwordSetupVerification } from "@/lib/auth/password-setup-verification";
import { reservedEmailGuard } from "@/lib/auth/reserved-email-guard";
import { securityAlerts } from "@/lib/auth/security-alerts";
import { socialOrgOAuthPlugin } from "@/lib/auth/social-org-oauth";
import {
	provisionSsoProviderOrganization,
	ssoVerifiedDomainMembershipPlugin,
} from "@/lib/auth/sso-organization-provisioning";
import { storeAppSessionPlugin } from "@/lib/auth/store-app-session";
import {
	getAuthAllowedHosts,
	getOrganizationPlatformOrigins,
	getStaticTrustedOrigins,
} from "@/lib/auth-domain-config";
import {
	enterpriseIdentityInvitationResendPlugin,
	refuseInvitationOutsideEnterpriseIdentity,
} from "@/lib/enterprise-identity/invitation-restriction";
import { sessionSsoStore } from "@/lib/enterprise-identity/session-sso-store";
import { ssoRequestOrigin } from "@/lib/enterprise-identity/sso-request-origin";
import {
	createSsoEnforcementPlugin,
	recordVerifiedSsoLogin,
} from "@/lib/enterprise-identity/sso-enforcement-plugin";
import { notifySecurityAlert } from "@/lib/notifications/security-alert-notifier";
import { canCreateOrganizationsForDeployment } from "@/lib/organization/creation-policy.server";
import { mfaAuthStore } from "@/lib/organization-mfa/auth-store";
import {
	createMfaAuthenticationPlugin,
	recordVerifiedMfaPasskey,
} from "@/lib/organization-mfa/authentication-plugin";
import { organizationSsoVerification } from "@/lib/organization-mfa/organization-access";
import { getOrganizationMfaRequirement } from "@/lib/organization-mfa/store";
import {
	API_KEY_HTTP_PATHS,
	API_KEY_PLUGIN_OPTIONS,
} from "@/lib/public-api/keys/plugin-config";
import {
	createSCIMCallbackModelRegistration,
	createZ8SCIMPlugin,
} from "@/lib/scim/auth-configuration";
import { guardSCIMSubjectAcquisitions } from "@/lib/scim/projection-guards";
import { createSCIMProjectionReplayLoader } from "@/lib/scim/projection-replay-api";
import { configureSCIMProjectionReplay } from "@/lib/scim/role-projection-replay";
import { signInMethodGuard } from "@/lib/auth/sign-in-method-guard";
import { HOSTED_APP_URL } from "@/lib/hosted-domain";
import { turnstileAuthGuard } from "@/lib/turnstile/auth-plugin";
import { getOrganizationBaseUrl } from "./app-url";
import { authDatabaseSchema } from "./auth-database-schema";
import { getDomainConfig } from "./domain/domain-service";
import {
	classifyDomainHost,
	getConfiguredMainOrigins,
	resolvePlatformOrganization,
} from "./domain/platform-domain";
import {
	sendOrganizationInvitationEmail,
	sendPasswordResetEmail,
	sendVerificationEmail,
} from "./email/auth-emails";
import { betterAuthLogger } from "./better-auth-logger";
import { createLogger } from "./logger";
import { secondaryStorage } from "./redis";

const logger = createLogger("Auth");
const authSecondaryStorage =
	createGuardedAuthSecondaryStorage(secondaryStorage);

export {
	completeRemovedMemberCleanup,
	revokeRemovedMemberAccess,
} from "@/lib/auth/member-removal-cleanup";

function getAuthSecrets() {
	const resolved = resolveAuthSecrets({
		primarySecret: env.BETTER_AUTH_SECRET,
		rotatedSecrets: env.BETTER_AUTH_SECRETS,
	});

	if (resolved.hadInvalidRotatedSecrets) {
		logger.warn(
			"BETTER_AUTH_SECRETS was provided but no valid entries were found. Falling back.",
		);
	}

	if (resolved.usedBuildTimeFallback) {
		logger.warn(
			"BETTER_AUTH_SECRET is unavailable during build; using a build-only auth secret fallback.",
		);
	}

	return resolved.secrets;
}

/**
 * OIDC origins of public identity providers whose hosts the provider owns and
 * tenants cannot publish content on. The SSO plugin fetches discovery only
 * from trusted origins, and every endpoint the discovery document names must
 * be trusted too. Other IdPs (Okta, Auth0, Keycloak, ...) are operator opt-in
 * through `SSO_TRUSTED_ORIGINS`.
 */
export const BUILT_IN_SSO_IDP_ORIGINS = [
	// Microsoft Entra ID: discovery, authorize, token, keys and logout; userinfo is on Graph.
	"https://login.microsoftonline.com",
	"https://graph.microsoft.com",
	// Google: discovery and authorize; token, userinfo and keys on googleapis.com.
	"https://accounts.google.com",
	"https://oauth2.googleapis.com",
	"https://openidconnect.googleapis.com",
	"https://www.googleapis.com",
] as const;

const AUTH_BASE_PATH = "/api/auth";

/**
 * Built-in IdP origins are trusted only where SSO discovery can run: direct
 * server-side `auth.api` calls (Better Auth hands those to `trustedOrigins` as
 * a request to the bare base path; provider registration is one) and the SSO
 * plugin's own endpoints. Browser-facing sign-in, email and social routes keep
 * them out of their redirect and origin checks.
 */
function isSSODiscoveryPath(pathname: string): boolean {
	const path = pathname.replace(/\/+$/, "");
	return (
		path === AUTH_BASE_PATH ||
		path.startsWith(`${AUTH_BASE_PATH}/sso/`) ||
		path === `${AUTH_BASE_PATH}/sign-in/sso`
	);
}

export async function getSSOTrustedOrigins(
	_request: Request,
	pathname: string,
	dependencies: {
		loadConfiguredOrigins: () => string[];
	} = {
		loadConfiguredOrigins: () => env.SSO_TRUSTED_ORIGINS?.split(",") ?? [],
	},
): Promise<string[]> {
	const origins = new Set<string>(
		isSSODiscoveryPath(pathname) ? BUILT_IN_SSO_IDP_ORIGINS : [],
	);

	for (const configuredOrigin of dependencies.loadConfiguredOrigins()) {
		const value = configuredOrigin.trim();
		if (!value) {
			continue;
		}

		try {
			origins.add(new URL(value).origin);
		} catch {
			logger.warn({ origin: value }, "Invalid origin in SSO_TRUSTED_ORIGINS");
		}
	}

	return [...origins];
}

type AuthDatabaseAdapterFactory = ReturnType<typeof drizzleAdapter>;
type AuthDatabaseAdapter = ReturnType<AuthDatabaseAdapterFactory>;
type AuthFindOneOptions = Parameters<AuthDatabaseAdapter["findOne"]>[0];

function withInsensitiveUserEmailWhere(
	options: AuthFindOneOptions,
): AuthFindOneOptions {
	if (options.model !== "user" || !Array.isArray(options.where)) {
		return options;
	}

	let changed = false;
	const where = options.where.map((clause) => {
		if (clause.field !== "email" || clause.mode) {
			return clause;
		}

		changed = true;
		return { ...clause, mode: "insensitive" as const };
	});

	return changed ? { ...options, where } : options;
}

function wrapEmailLookupCaseInsensitiveAdapter(
	adapter: AuthDatabaseAdapter,
): AuthDatabaseAdapter {
	return {
		...adapter,
		findOne: (options) =>
			adapter.findOne(withInsensitiveUserEmailWhere(options)),
		// Lookups inside Better Auth's own (and coordinated) transactions too.
		transaction: (callback) =>
			adapter.transaction((transactionAdapter) =>
				callback({
					...transactionAdapter,
					findOne: (options) =>
						transactionAdapter.findOne(withInsensitiveUserEmailWhere(options)),
				}),
			),
	};
}

export function makeEmailLookupCaseInsensitiveAdapter(
	adapter: AuthDatabaseAdapterFactory,
): AuthDatabaseAdapterFactory;
export function makeEmailLookupCaseInsensitiveAdapter(
	adapter: AuthDatabaseAdapter,
): AuthDatabaseAdapter;
export function makeEmailLookupCaseInsensitiveAdapter(
	adapter: AuthDatabaseAdapterFactory | AuthDatabaseAdapter,
): AuthDatabaseAdapterFactory | AuthDatabaseAdapter {
	if (typeof adapter === "function") {
		return (options) => wrapEmailLookupCaseInsensitiveAdapter(adapter(options));
	}

	return wrapEmailLookupCaseInsensitiveAdapter(adapter);
}

export const auth = betterAuth({
	logger: betterAuthLogger,
	secrets: getAuthSecrets(),
	baseURL: {
		allowedHosts: getAuthAllowedHosts(),
		fallback: getConfiguredMainOrigins()[0] ?? HOSTED_APP_URL,
		protocol: "auto",
	},
	//baseURL: env.BETTER_AUTH_URL || "http://localhost:3000",

	// Dynamic trusted origins for custom domains
	// This allows auth requests from verified custom domains that proxy to the app
	trustedOrigins: async (request) => {
		const origins = getStaticTrustedOrigins();

		if (!request) return origins;

		const pathname = new URL(request.url).pathname;
		const host = request.headers.get("host");
		if (!host) return origins;

		// Add current host to trusted origins
		const protocol = host.includes("localhost") ? "http" : "https";
		const currentOrigin = `${protocol}://${host}`;
		origins.push(currentOrigin);

		const normalizedHost = host.toLowerCase().replace(/:\d+$/, "");
		// Add both generated platform URLs when the request is on a platform org URL.
		try {
			const platformDomain = classifyDomainHost(normalizedHost);
			if (platformDomain?.type === "platformOrganization") {
				const platformOrganization = await resolvePlatformOrganization(
					platformDomain.label,
				);
				if (platformOrganization) {
					origins.push(
						...getOrganizationPlatformOrigins({
							id: platformOrganization.id,
							slug: platformOrganization.slug,
						}),
					);
				}
			}
		} catch (error) {
			logger.warn(
				{ error, host },
				"Failed to verify platform domain for trusted origins",
			);
		}

		// Verify against registered custom domains
		try {
			const domainConfig = await getDomainConfig(normalizedHost);
			if (domainConfig) {
				// domainConfig is only returned if domain is verified (see getDomainConfig implementation)
				origins.push(`https://${normalizedHost}`);
			}
		} catch (error) {
			logger.warn(
				{ error, host },
				"Failed to verify custom domain for trusted origins",
			);
		}

		try {
			const ssoOrigins = await getSSOTrustedOrigins(request, pathname);
			origins.push(...ssoOrigins);
		} catch (error) {
			logger.warn({ error }, "Failed to resolve SSO trusted origins");
		}

		return [...new Set(origins)];
	},

	// Organization API keys are managed only through the guarded settings actions,
	// which write the key, the per-org limit and the audit entry in one transaction
	// (#763). The plugin's own HTTP endpoints would bypass all three.
	disabledPaths: [...API_KEY_HTTP_PATHS],

	advanced: {
		database: {
			joins: true,
		},
		ipAddress: {
			ipv6Subnet: 64,
		},
	},

	// Secondary storage for session caching (Redis)
	// This dramatically improves session retrieval performance
	secondaryStorage: authSecondaryStorage,

	verification: {
		storeIdentifier: {
			default: "plain",
			overrides: {
				"email-verification": "hashed",
				"password-reset": "hashed",
			},
		},
		storeInDatabase: true,
	},

	// User additional fields - these will be included in the generated schema
	user: {
		additionalFields: AUTH_USER_ADDITIONAL_FIELDS,
	},

	emailAndPassword: {
		enabled: true,
		requireEmailVerification: true,
		// Recipient language: saved, then the request's page language, then the
		// primary organization's default, then en (#812).
		sendResetPassword: async ({ user, url }, request) => {
			await sendPasswordResetEmail({ user, url, request });
		},
	},
	emailVerification: {
		sendOnSignUp: true,
		sendVerificationEmail: async ({ user, url }, request) => {
			await sendVerificationEmail({ user, url, request });
		},
	},
	session: {
		expiresIn: 60 * 60 * 24 * 30, // 30 days
		updateAge: 60 * 60 * 24, // Extend session expiry on daily activity (sliding window)
		storeSessionInDatabase: true, // Keep DB as source of truth for revocation
		cookieCache: { enabled: false }, // Ban and SSO checks require authoritative server-side reads.
	},
	// Use secondary storage for rate limiting as well
	rateLimit: {
		storage: "secondary-storage",
	},
	socialProviders: {
		google: {
			clientId: env.GOOGLE_CLIENT_ID || "",
			clientSecret: env.GOOGLE_CLIENT_SECRET || "",
			enabled: !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET,
		},
		github: {
			clientId: env.GITHUB_CLIENT_ID || "",
			clientSecret: env.GITHUB_CLIENT_SECRET || "",
			enabled: !!env.GITHUB_CLIENT_ID && !!env.GITHUB_CLIENT_SECRET,
		},
		linkedin: {
			clientId: env.LINKEDIN_CLIENT_ID || "",
			clientSecret: env.LINKEDIN_CLIENT_SECRET || "",
			enabled: !!env.LINKEDIN_CLIENT_ID && !!env.LINKEDIN_CLIENT_SECRET,
		},
		apple: {
			clientId: env.APPLE_CLIENT_ID || "",
			clientSecret: env.APPLE_CLIENT_SECRET || "",
			enabled: !!env.APPLE_CLIENT_ID && !!env.APPLE_CLIENT_SECRET,
		},
	},
	database: makeEmailLookupCaseInsensitiveAdapter(
		// Hooks and SCIM callbacks take their guards on Better Auth's transaction (#314);
		// SCIM subject locks take them in the plugin's sorted user order (#429).
		guardSCIMSubjectAcquisitions(
			drizzleAdapter(captureAuthTransactions(db), {
				provider: "pg",
				schema: authDatabaseSchema,
				transaction: true,
			}),
		),
	),
	// A plugin that adds tables or fields must also be added to `auth.cli.ts`,
	// the config `bun run auth:generate` reads.
	plugins: [
		turnstileAuthGuard(),
		signInMethodGuard(), // Methods turned off on an organization's sign-in host (#1885)
		accountBanPlugin(),
		reservedEmailGuard(), // Kiosk-only placeholder addresses never sign in (#857)
		passwordSetupVerification(), // A kiosk-only employee's new address is verified by its setup link (#857)
		securityAlerts(notifySecurityAlert), // Password replaced, 2FA on or off: alert the user (#1180)
		socialOrgOAuthPlugin(),
		bearer(), // Enable Bearer token auth for desktop app
		createZ8SCIMPlugin(getSCIMCredentialHashSecret()),
		admin({
			defaultRole: "user",
			adminRole: "admin",
		}),
		organization({
			allowUserToCreateOrganization: async (user) => {
				// Check if user has permission to create organizations
				const userRecord = await db.query.user.findFirst({
					where: eq(schema.user.id, user.id),
				});
				const userCanCreateOrganizations =
					userRecord?.role === "admin" ||
					(userRecord?.canCreateOrganizations ?? false);

				return canCreateOrganizationsForDeployment(userCanCreateOrganizations);
			},
			organizationLimit: 5,
			membershipLimit: 100,
			organizationRoles: ["owner", "admin", "member"],
			creatorRole: "owner",
			// Schema customization for organization and invitation tables
			schema: AUTH_ORGANIZATION_SCHEMA,
			sendInvitationEmail: async (data) => {
				// Use organization's custom domain if verified
				const appUrl = await getOrganizationBaseUrl(data.organization.id);
				const invitationUrl = `${appUrl}/accept-invitation/${data.invitation.id}`;

				// In the organization's default language; the inviter's is ignored (#812).
				await sendOrganizationInvitationEmail({
					organizationId: data.organization.id,
					organizationName: data.organization.name,
					email: data.email,
					inviterName: data.inviter.user.name,
					role: data.role,
					invitationUrl,
				});
			},
			// Membership, role and removal writers take their configuration/access
			// guards in their own transaction (#314); see auth-mutation-coordination.
			organizationHooks: createCoordinatedOrganizationHooks({
				// Timezone changes go through the protected settings writer (#311); the
				// SSO approval setting has no protected writer and cannot change (#318).
				beforeUpdateOrganization: async ({ organization }) => {
					rejectOrganizationTimezoneUpdate(organization);
					rejectOrganizationSsoApprovalUpdate(organization);
				},

				findOrganizationSlug: async (organizationId) =>
					(
						await db.query.organization.findFirst({
							where: eq(schema.organization.id, organizationId),
							columns: { slug: true },
						})
					)?.slug,

				// Enterprise identity "Restrict invites" for new invitations; resends
				// skip this hook and are covered by the resend plugin below (#1024).
				beforeCreateInvitation: refuseInvitationOutsideEnterpriseIdentity,

				// Both join in the membership's auth transaction (#1666); their
				// after-commit steps send the seat signal once it committed.
				joinOnAcceptedInvitation,
				joinOnAddedMember,
			}),
		}),
		twoFactor({
			issuer: "Z8",
			backupCodeLength: 8,
			backupCodeCount: 10,
		}),
		passkey({
			rpName: "Z8",
			authenticatorSelection: { userVerification: "required" },
			authentication: { afterVerification: recordVerifiedMfaPasskey },
			// rpID must be a static string - passkeys are domain-bound by WebAuthn spec.
			// Users accessing via custom domains will need to register separate passkeys.
			// For multi-tenant with custom domains, consider using the origin option instead.
			rpID: env.PASSKEY_RP_ID || "localhost",
		}),
		ssoRequestOrigin,
		sso({
			// Enable domain verification for SSO providers
			domainVerification: AUTH_SSO_DOMAIN_VERIFICATION,
			saml: {
				enableSingleLogout: true,
				wantLogoutRequestSigned: true,
				wantLogoutResponseSigned: true,
				enableInResponseToValidation: true,
				allowIdpInitiated: true,
				requestTTL: 10 * 60 * 1000,
				clockSkew: 60 * 1000,
				requireTimestamps: true,
				algorithms: {
					onDeprecated: "reject",
				},
				maxResponseSize: 512 * 1024,
				maxMetadataSize: 100 * 1024,
			},
			redirectURI: "/sso/callback",
			// The plugin's membership insert cannot join a guarded transaction, so z8
			// owns provider-bound and verified-domain membership (#314).
			organizationProvisioning: { disabled: true },
			// Capture provenance on every verified SSO login, including existing users.
			provisionUserOnEveryLogin: true,
			// Provision the provider organization's employee and membership.
			provisionUser: async ({ user, userInfo, provider }) => {
				await provisionSsoProviderOrganization(db, {
					user,
					userInfo,
					provider,
				});
				await recordVerifiedSsoLogin({ user, provider });
			},
		}),
		ssoVerifiedDomainMembershipPlugin(db),
		authMutationCoordinationPlugin(),
		// Public API keys (#763): owned by the organization (`referenceId`), scopes in
		// `permissions`, the key creator in metadata for attribution only (ADR 0001).
		// The plugin verifies keys and enforces their per-key rate limit.
		apiKey(API_KEY_PLUGIN_OPTIONS),
		createMfaAuthenticationPlugin(mfaAuthStore),
		createSsoEnforcementPlugin(
			sessionSsoStore,
			async (subject, organizationId) =>
				getOrganizationMfaRequirement(
					subject,
					organizationId,
					!!(await organizationSsoVerification(subject, organizationId)),
				),
		),
		enterpriseIdentityInvitationResendPlugin(),
		// Server-only: hands an exchanged store app session to the web view (#842).
		storeAppSessionPlugin(),
		nextCookies(),
		createSCIMCallbackModelRegistration(),
	],
});

configureSCIMProjectionReplay(createSCIMProjectionReplayLoader(auth.api));

/**
 * Runs a Better Auth membership, role or access mutation (`auth.api.*`) in
 * one coordinated transaction; its hooks refuse to write outside one.
 */
export function runAuthMutation<T>(mutation: () => Promise<T>): Promise<T> {
	return runCoordinatedAuthMutation(auth.$context, mutation);
}

/** `/api/auth` entry: coordinated mutation paths run in one transaction. */
export function handleAuthRequest(
	request: Request,
	handle: (request: Request) => Promise<Response>,
): Promise<Response> {
	return handleCoordinatedAuthRequest(auth.$context, request, handle);
}
