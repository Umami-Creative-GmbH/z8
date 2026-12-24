import type { ReactNode } from "react";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";
import { PayrollLoading } from "./payroll-loading";

export default function FeatureLayout({
	children,
	params,
}: {
	children: ReactNode;
	params: Promise<{ locale: string }>;
}) {
	return (
		<RouteTranslationBoundary route="/payroll" params={params} fallback={<PayrollLoading />}>
			{children}
		</RouteTranslationBoundary>
	);
}
