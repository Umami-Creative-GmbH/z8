import type { ReactNode } from "react";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";
import { SuspendedBillingLoading } from "./suspended/suspended-billing-loading";

export default function FeatureLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary
			route="/billing"
			params={params}
			fallback={<SuspendedBillingLoading />}
		>
			{children}
		</RouteTranslationBoundary>
	);
}
