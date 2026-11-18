"use client";

import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

// Client-only command reservations outlive Activity cleanup and actual route unmount.
// They never retry commands or replace canonical server authorization.
const commands = new Set<symbol>();
const listeners = new Set<() => void>();
function changed() {
	for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
export function reserveAccountCommand() {
	if (commands.size) return null;
	const ticket = Symbol("platform-account-command");
	commands.add(ticket);
	changed();
	return () => {
		commands.delete(ticket);
		changed();
	};
}
export function hasAccountCommand() {
	return commands.size > 0;
}
export function useAccountCommandPending() {
	return useSyncExternalStore(
		subscribe,
		() => commands.size > 0,
		() => false,
	);
}
export function useAccountLifetime() {
	const lifetime = useRef<symbol | null>(null);
	useLayoutEffect(() => {
		lifetime.current = Symbol("platform-account-arrival");
		return () => {
			lifetime.current = null;
		};
	}, []);
	return lifetime;
}
