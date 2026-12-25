import type { ReactNode } from "react";
import { AuthContentLoading } from "@/components/shells/auth-content-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

export default function FeatureLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary route="/join" params={params} fallback={<AuthContentLoading />}>
			{children}
		</RouteTranslationBoundary>
	);
}
