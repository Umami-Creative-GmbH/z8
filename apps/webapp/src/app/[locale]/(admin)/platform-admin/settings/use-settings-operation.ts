"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { runWithCleanup } from "@/lib/run-with-cleanup";

/** Route-local admission lifetime; transport reservations survive React Activity. */
export function useSettingsOperation(scope: string | null) {
	const arrival = useRef<object | null>(null);
	const pending = useRef(false);
	const [working, setWorking] = useState(false);
	useLayoutEffect(() => {
		arrival.current = scope ? {} : null;
		return () => {
			arrival.current = null;
		};
	}, [scope]);
	return {
		working,
		pending,
		current: (token: object | null) => token !== null && token === arrival.current,
		invalidate: () => {
			arrival.current = scope ? {} : null;
		},
		submit: (work: (token: object) => Promise<void>) => {
			if (!arrival.current || pending.current) return;
			const token = arrival.current;
			pending.current = true;
			setWorking(true);
			void runWithCleanup(
				() => work(token),
				() => {
					pending.current = false;
					setWorking(false);
				},
			);
		},
	};
}
