import { Effect } from "effect";
import { AuthorizationError, type DatabaseError } from "@/lib/effect/errors";
import { AuthService } from "@/lib/effect/services/auth.service";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { canAccessOrganization } from "@/lib/organization-mfa/organization-access";

/**
 * The operational equipment caller: the session user in their active
 * organization after its authentication policy. Equipment authority itself is
 * decided inside each transaction.
 */
export const equipmentActor = Effect.gen(function* () {
	const auth = yield* AuthService;
	const session = yield* auth.getSession();
	const organizationId = session.session.activeOrganizationId;
	const database = yield* DatabaseService;
	if (
		!organizationId ||
		!(yield* database.query("equipment.authentication", () =>
			canAccessOrganization(session.session, organizationId, database.db),
		))
	)
		return yield* Effect.fail(
			new AuthorizationError({
				message: "Equipment access is not available.",
				resource: "equipment",
				action: "read",
			}),
		);
	return { userId: session.user.id, organizationId, session: session.session };
});

/** An authorization refusal raised inside a database step surfaces as itself. */
export const surfaceAuthorization = (error: DatabaseError) =>
	error.cause instanceof AuthorizationError ? error.cause : error;
