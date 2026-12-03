"use server";

import { Effect } from "effect";
import { z } from "zod";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { organizationAction } from "@/lib/organization-action/organization-action";
import {
	AVATAR_ID_MAX_LENGTH,
	AVATAR_LOOKUP_LIMIT,
	type AvatarIdentityMap,
} from "./avatar-directory";
import { readAvatarIdentities } from "./avatar-identities";

/**
 * Whose avatar each id shows, for the people of the caller's active
 * organization. Any member may ask: colleagues' names and pictures are already
 * theirs to see in the Org Explorer.
 */
export const resolveAvatarIdentities = organizationAction(
	{
		name: "avatars.resolveIdentities",
		requires: "member",
		schema: z.array(z.string().min(1).max(AVATAR_ID_MAX_LENGTH)).max(AVATAR_LOOKUP_LIMIT),
	},
	({ organizationId, input: ids }) =>
		Effect.gen(function* () {
			if (ids.length === 0) return {} satisfies AvatarIdentityMap;
			const dbService = yield* DatabaseService;
			return yield* dbService.query("avatars.resolveIdentities", () =>
				readAvatarIdentities(dbService.db, { organizationId, ids }),
			);
		}),
);
