import type { ReactNode } from "react";
import { AuthShellControls } from "@/components/auth-shell-controls";
import { RequestBrandColors } from "@/components/brand-colors/request-brand-colors";
import { InfoFooter } from "@/components/info-footer";
import { pageSafeAreaPaddingClassName } from "@/components/ui/safe-area";
import { StandalonePageLoading } from "@/components/shells/standalone-page-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

export default function LegalLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary
			route="/legal"
			params={params}
			fallback={<StandalonePageLoading className="max-w-4xl" />}
		>
			<RequestBrandColors />
			<div className="min-h-svh overflow-x-hidden bg-background">
				<section
					className={`flex min-h-svh flex-col px-4 sm:px-8 lg:px-10 ${pageSafeAreaPaddingClassName}`}
				>
					<div className="flex items-center justify-end gap-2">
						<AuthShellControls />
					</div>

					<main className="flex flex-1 justify-center py-8 sm:py-10">
						<div className="w-full max-w-4xl">{children}</div>
					</main>

					<div className="pt-2 pb-2">
						<InfoFooter />
					</div>
				</section>
			</div>
		</RouteTranslationBoundary>
	);
}
