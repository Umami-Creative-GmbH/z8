import type { ReactNode } from "react";
import { NeutralPageLoading } from "@/components/shells/neutral-page-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

export default function FeatureLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary
			route="/time-tracking"
			params={params}
			fallback={<NeutralPageLoading frame="page-wide" />}
		>
			{children}
		</RouteTranslationBoundary>
	);
}
