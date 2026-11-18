"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use, useLayoutEffect, useRef } from "react";
import type { AuditReadAccess } from "./audit-access";

type Scope = {
	userId: string;
	organizationId: string;
	readId: string;
	dataId?: string;
	active: boolean;
	current?: () => boolean;
	readAccess?: AuditReadAccess;
};
export const AuditScope = createContext<Scope | null>(null);

export function AuditTabScope({ active, children }: { active: boolean; children: ReactNode }) {
	const scope = use(AuditScope);
	return (
		<AuditScope value={scope ? { ...scope, active: scope.active && active } : null}>
			{children}
		</AuditScope>
	);
}

/** Presentation reservation only. Every action still performs canonical admission. */
export function useAuditCommand(name: string) {
	const scope = use(AuditScope);
	const client = useQueryClient();
	const key = ["audit-command", scope?.userId, scope?.organizationId, name];
	const { data: busy } = useQuery({
		queryKey: key,
		queryFn: () => false,
		initialData: false,
		enabled: false,
		gcTime: Infinity,
	});
	const lifetime = useRef<object | null>(null);
	const active = scope?.active ?? true;
	const isActive = () => active && (scope?.current?.() ?? true);
	useLayoutEffect(() => {
		lifetime.current = active ? { readId: scope?.readId } : null;
		return () => {
			lifetime.current = null;
		};
	}, [active, scope?.readId]);
	return {
		busy,
		refresh: (readers: string[]) =>
			Promise.all(
				readers.map((reader) =>
					client.invalidateQueries({ queryKey: [reader, scope?.organizationId] }),
				),
			),
		capture: () => (isActive() ? lifetime.current : null),
		current: (ticket: object | null) =>
			isActive() && ticket !== null && lifetime.current === ticket,
		reserve: () => {
			if (!isActive() || !lifetime.current || client.getQueryData(key)) return null;
			client.setQueryData(key, true);
			return lifetime.current;
		},
		release: () => {
			client.setQueryData(key, false);
		},
	};
}
