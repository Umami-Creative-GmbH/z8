"use client";

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import type { AvatarDirectory, AvatarIdentity } from "./avatar-directory";

/** The organization's avatar directory; null outside the app shell, where avatars show what they are given. */
export const AvatarDirectoryContext = createContext<AvatarDirectory | null>(null);

export function useAvatarDirectory(): AvatarDirectory | null {
	return useContext(AvatarDirectoryContext);
}

const subscribeToNothing = () => () => {};

export interface AvatarIdentityLookup {
	/** The person `id` names, once known; null when the directory has no answer. */
	identity: AvatarIdentity | null;
	/** The lookup has not settled yet, so nothing is known about the person. */
	isResolving: boolean;
}

/**
 * Who `id` (a user id or an employee id) names, from the organization's avatar
 * directory. `enabled: false` asks for nothing, for an avatar that already has
 * a working picture.
 */
export function useAvatarIdentity(id: string, enabled: boolean): AvatarIdentityLookup {
	const directory = useAvatarDirectory();
	const source = enabled && id !== "" ? directory : null;
	const identity = useSyncExternalStore(
		source?.subscribe ?? subscribeToNothing,
		() => (source ? source.peek(id) : null),
		// Server HTML and hydration agree: nothing is known yet.
		() => (source ? undefined : null),
	);

	useEffect(() => {
		source?.request(id);
	}, [source, id]);

	return { identity: identity ?? null, isResolving: identity === undefined };
}
