import type { ReactNode } from "react";
import { NeutralPageLoading } from "@/components/shells/neutral-page-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

export default function PersonnelFilesLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary
			route="/personnel-files"
			params={params}
			fallback={<NeutralPageLoading />}
		>
			{children}
		</RouteTranslationBoundary>
	);
}
