import type { ReactNode } from "react";
import { RequestBrandColors } from "@/components/brand-colors/request-brand-colors";
import { StandalonePageLoading } from "@/components/shells/standalone-page-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

/**
 * The kiosk page (#859) lives outside the authenticated app shell: a kiosk
 * device has no user session and authenticates with its device token.
 */
export default function KioskLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary
			route="/kiosk"
			params={params}
			fallback={<StandalonePageLoading className="max-w-md" />}
		>
			<RequestBrandColors />
			{children}
		</RouteTranslationBoundary>
	);
}
