import type { ReactNode } from "react";
import { OffdotTimeLogo } from "@/components/brand/offdot-time-logo";
import { StandalonePageLoading } from "@/components/shells/standalone-page-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";
import { getTranslate } from "@/tolgee/server";

interface SetupLayoutProps {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}

export default function SetupLayout({ children, params }: SetupLayoutProps) {
	return (
		<RouteTranslationBoundary
			route="/setup"
			params={params}
			fallback={<StandalonePageLoading className="max-w-md" />}
		>
			<SetupLayoutContent>{children}</SetupLayoutContent>
		</RouteTranslationBoundary>
	);
}

async function SetupLayoutContent({ children }: { children: ReactNode }) {
	const t = await getTranslate();

	return (
		<div className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-background to-muted/20 p-4">
			<div className="mb-8 flex flex-col items-center gap-2">
				<div className="flex size-16 items-center justify-center rounded-2xl bg-[#131416] text-white">
					<OffdotTimeLogo className="h-9 w-auto" variant="short" />
				</div>
				<h1 className="text-2xl font-semibold tracking-tight">
					{t("setup:setup.layout.title", "Initial Setup")}
				</h1>
				<p className="text-sm text-muted-foreground">
					{t("setup:setup.layout.subtitle", "Configure your platform to get started")}
				</p>
			</div>
			{children}
		</div>
	);
}
