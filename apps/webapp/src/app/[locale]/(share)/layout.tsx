import type { ReactNode } from "react";
import { RequestBrandColors } from "@/components/brand-colors/request-brand-colors";
import { StandalonePageLoading } from "@/components/shells/standalone-page-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

interface ShareLayoutProps {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}

/** Report share link pages (#806): no app navigation, no sign-in, no analytics. */
export default function ShareLayout({ children, params }: ShareLayoutProps) {
	return (
		<RouteTranslationBoundary
			route="/share"
			params={params}
			fallback={<StandalonePageLoading className="max-w-5xl" />}
		>
			<RequestBrandColors />
			<div className="min-h-svh bg-background">{children}</div>
		</RouteTranslationBoundary>
	);
}
