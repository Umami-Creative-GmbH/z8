"use client";

import { createContext, use, useLayoutEffect, useRef, useState } from "react";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useApprovalCapability } from "./approval-capability";

type TaskScope = {
	enabled: boolean;
	current: () => boolean;
	arrival: string;
	readKey: string;
	refreshTriage: () => Promise<void>;
	reserve: (task: string) => (() => void) | null;
};
export const ApprovalScope = createContext<TaskScope | null>(null);

export function useApprovalReadKey() {
	const key = use(ApprovalScope)?.readKey ?? "standalone";
	const version = useApprovalCapability()?.version;
	return version ? `${key}:approved:${version}` : key;
}
export function useApprovalTaskAvailable() {
	return use(ApprovalScope)?.enabled ?? true;
}
export function useApprovalTriageRefresh() {
	return use(ApprovalScope)?.refreshTriage;
}

/** Reserve at the DOM event, before TanStack's asynchronous validation. */
export function useApprovalTask(task: string, target: unknown = task) {
	const scope = use(ApprovalScope);
	const capability = useApprovalCapability();
	const identity = useRef<{ target: unknown; arrival: string | undefined } | null>(null);
	const mounted = useRef(false);
	const busy = useRef(false);
	const [pending, setPending] = useState(false);
	useLayoutEffect(() => {
		mounted.current = true;
		identity.current = { target, arrival: scope?.arrival };
		return () => {
			mounted.current = false;
			identity.current = null;
		};
	}, [target, scope?.arrival]);
	function reserve<T>(values: T) {
		if (busy.current || (scope && !scope.current()) || (capability && !capability.current()))
			return null;
		const release = scope?.reserve(task);
		if (scope && !release) return null;
		busy.current = true;
		setPending(true);
		const capturedIdentity = identity.current;
		const ticket = {
			values: structuredClone(values),
			current: () =>
				mounted.current &&
				identity.current === capturedIdentity &&
				(!scope || scope.current()) &&
				(!capability || capability.current()),
			finish: () => {
				release?.();
				busy.current = false;
				if (mounted.current) setPending(false);
			},
		};
		return ticket;
	}
	return { pending, available: scope?.enabled ?? true, reserve, run: runWithCleanup };
}
