import "server-only";
import { type ReactNode, Suspense } from "react";
import { FeatureTranslationProvider } from "./feature-provider";
import { loadRouteCatalogSlice } from "./load-translations";
import { getRouteCatalogScope } from "./route-catalog-scopes";

type Props = {
	route: string;
	params: Promise<{ locale: string }>;
	children: ReactNode;
};

async function RouteCatalog({ route, params, children }: Props) {
	const { locale } = await params;
	const scope = getRouteCatalogScope(route);
	if (!scope) throw new Error(`No translation scope for ${route}`);
	const slice = await loadRouteCatalogSlice(locale, scope);
	return <FeatureTranslationProvider slice={slice}>{children}</FeatureTranslationProvider>;
}

/** Keep feature content hidden until its public catalog is ready. The parent
 * shell retains shared error/dialog translations if acquisition rejects.
 *
 * A page that suspends without a boundary of its own suspends into this one. Pass
 * `fallback` for such pages. It renders outside the route's catalog, so it may only
 * use labels from the shared shell catalog, and it needs the page's width.
 */
export function RouteTranslationBoundary({
	fallback = null,
	...props
}: Props & { fallback?: ReactNode }) {
	return (
		<Suspense fallback={fallback}>
			<RouteCatalog {...props} />
		</Suspense>
	);
}
