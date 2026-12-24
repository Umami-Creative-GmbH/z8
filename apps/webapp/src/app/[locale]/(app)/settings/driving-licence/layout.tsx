import type { ReactNode } from "react";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

export default function DrivingLicenceSettingsLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary
			route="/settings/driving-licence"
			params={params}
			fallback={<SettingsContentLoading width="standard" />}
		>
			{children}
		</RouteTranslationBoundary>
	);
}
