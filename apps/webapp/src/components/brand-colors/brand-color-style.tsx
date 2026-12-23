"use client";

import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

const subscribeToHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

/**
 * Applies brand colors to the whole document while its route is visible.
 *
 * Next keeps recently left routes in the DOM inside a hidden `<Activity>`, where a style element
 * still applies, so leaving a branded page would recolor platform admin. The layout effect runs
 * only while the route is visible and turns the style on; its cleanup turns it off.
 *
 * The `media` prop covers a style that first mounts while already hidden, whose effect never ran.
 * It stays constant after hydration, so React does not overwrite the value set by the effect.
 * Server HTML has no `media`: the colors apply before hydration.
 */
export function BrandColorStyle({ css }: { css: string }) {
	const hydrated = useSyncExternalStore(subscribeToHydration, clientHydrated, serverHydrated);
	const ref = useRef<HTMLStyleElement>(null);

	useLayoutEffect(() => {
		const style = ref.current;
		if (!style) return;
		style.media = "all";
		return () => {
			style.media = "not all";
		};
	}, [hydrated]);

	// No `href` or `precedence`: React would hoist the style and keep it after unmount.
	return (
		<style ref={ref} data-brand-colors="" media={hydrated ? "not all" : undefined}>
			{css}
		</style>
	);
}
