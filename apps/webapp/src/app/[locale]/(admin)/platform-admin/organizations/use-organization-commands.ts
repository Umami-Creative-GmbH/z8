"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { PlatformOrganization } from "@/lib/effect/services/platform-admin.service";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import {
	deleteOrganizationAction,
	suspendOrganizationAction,
	unsuspendOrganizationAction,
} from "./actions";

export type OrganizationCommand = "suspend" | "delete" | "unsuspend";
export type OrganizationDraft = {
	reason: string;
	confirmation: string;
	immediate: boolean;
	skipNotification: boolean;
};
export type OrganizationActivation = {
	organization: PlatformOrganization;
	mode: OrganizationCommand;
	current: () => boolean;
	release: () => void;
};

/** Reservations outlive Activity effect cleanup; feedback belongs to one visible lifetime. */
export function useOrganizationCommands(sessionId: string | undefined, view: string) {
	const allowed = !!sessionId;
	const scope = JSON.stringify([sessionId, view]);
	const lifetime = useRef(0);
	const active = useRef<string | null>(null);
	const lock = useRef<OrganizationActivation | null>(null);
	const [pending, setPending] = useState<OrganizationActivation | null>(null);
	useLayoutEffect(() => {
		lifetime.current += 1;
		active.current = scope;
		return () => {
			active.current = null;
			lifetime.current += 1;
		};
	}, [scope]);

	function reserve(organization: PlatformOrganization, mode: OrganizationCommand) {
		if (!allowed || active.current !== scope || lock.current || organization.deletedAt) return null;
		const epoch = lifetime.current;
		const activation: OrganizationActivation = {
			organization: { ...organization },
			mode,
			current: () =>
				active.current !== null && lifetime.current === epoch && lock.current === activation,
			release: () => {
				if (lock.current !== activation) return;
				lock.current = null;
				setPending(null);
			},
		};
		lock.current = activation;
		setPending(activation);
		return activation;
	}

	async function execute(activation: OrganizationActivation, draft: OrganizationDraft) {
		if (!sessionId || !activation.current()) return null;
		if (activation.mode === "suspend") {
			if (!draft.reason) return null;
			return suspendOrganizationAction(activation.organization.id, draft.reason, sessionId);
		}
		if (activation.mode === "delete") {
			if (draft.confirmation !== activation.organization.name) return null;
			return deleteOrganizationAction(
				activation.organization.id,
				draft.immediate,
				draft.skipNotification,
				sessionId,
			);
		}
		return unsuspendOrganizationAction(activation.organization.id, sessionId);
	}

	return {
		allowed,
		scope,
		pending,
		reserve,
		execute,
		isReserved: () => lock.current !== null,
		run: runWithCleanup,
	};
}
