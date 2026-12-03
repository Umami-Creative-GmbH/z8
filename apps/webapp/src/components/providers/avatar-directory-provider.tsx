"use client";

import { type ReactNode, useMemo } from "react";
import { resolveAvatarIdentities } from "@/lib/avatar/actions";
import { createAvatarDirectory } from "@/lib/avatar/avatar-directory";
import { AvatarDirectoryContext } from "@/lib/avatar/use-avatar-identity";

async function lookUpAvatarIdentities(ids: string[]) {
	const result = await resolveAvatarIdentities(ids);
	if (!result.success) throw new Error(result.error);
	return result.data;
}

/**
 * Gives every `UserAvatar` below it the active organization's avatar directory,
 * so each shows the person's uploaded picture whether or not the view that
 * renders it loaded one. A directory belongs to one organization.
 */
export function AvatarDirectoryProvider({
	organizationId,
	children,
}: {
	organizationId: string | null | undefined;
	children: ReactNode;
}) {
	const directory = useMemo(
		() => (organizationId ? createAvatarDirectory(lookUpAvatarIdentities) : null),
		[organizationId],
	);

	return (
		<AvatarDirectoryContext.Provider value={directory}>{children}</AvatarDirectoryContext.Provider>
	);
}
