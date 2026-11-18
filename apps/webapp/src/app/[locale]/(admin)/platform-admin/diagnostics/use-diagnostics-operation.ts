"use client";

import { useLayoutEffect, useRef, useState } from "react";

/** Activity retirement invalidates feedback, while unsettled work keeps its reservation. */
export function useDiagnosticsOperation() {
	const lifetime = useRef<object>({});
	const reserved = useRef(false);
	const [pending, setPending] = useState(false);
	useLayoutEffect(() => {
		lifetime.current = {};
		return () => {
			lifetime.current = {};
		};
	}, []);
	return {
		pending,
		reserve() {
			if (reserved.current) return null;
			reserved.current = true;
			setPending(true);
			return lifetime.current;
		},
		isCurrent(arrival: object) {
			return lifetime.current === arrival;
		},
		release() {
			reserved.current = false;
			setPending(false);
		},
	};
}
