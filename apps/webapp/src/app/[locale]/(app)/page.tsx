import { connection } from "next/server";
import { Suspense } from "react";
import { ServerSectionCards } from "@/components/dashboard/server-section-cards";
import { NoOrganizationError } from "@/components/errors/no-organization-error";
import { DashboardHeadingSkeleton, SectionCardsSkeleton } from "@/components/section-cards";
import { LoadingRegion } from "@/components/ui/loading-region";
import {
	getRenderOnboardingStatus as getOnboardingStatus,
	getRenderPendingInvitationId as getPendingInvitationId,
	getRenderUserOrganizations as getUserOrganizations,
} from "@/lib/auth/render-context";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { getOnboardingStepPath } from "@/lib/validations/onboarding";
import { NeutralPageLoading } from "@/components/shells/neutral-page-loading";
import { RouteTranslationBoundary } from "@/tolgee/route-boundary";

export const instant = true;

async function DashboardPageContent() {
	// Fetch onboarding status and organizations in parallel to eliminate waterfall
	// Dashboard auth and domain database lookups must execute per request.
	await connection();
	const [onboardingStatus, organizations, pendingInvitationId] = await Promise.all([
		getOnboardingStatus(),
		getUserOrganizations(),
		getPendingInvitationId(),
	]);
	const hasOrganizations = organizations.length > 0;

	if (!hasOrganizations && pendingInvitationId) {
		return redirectWithLocale(`/accept-invitation/${pendingInvitationId}`);
	}

	// Redirect if onboarding not complete
	if (onboardingStatus && !onboardingStatus.onboardingComplete) {
		return redirectWithLocale(getOnboardingStepPath(onboardingStatus.onboardingStep));
	}

	if (!hasOrganizations) {
		return (
			<div className="page-wide flex flex-1 flex-col">
				<NoOrganizationError className="w-full max-w-xl" />
			</div>
		);
	}

	return (
		<div data-testid="dashboard-content" className="page-wide flex flex-1 flex-col gap-4 md:gap-6">
			<div className="contents">
				<Suspense
					fallback={
						<>
							<DashboardHeadingSkeleton />
							<SectionCardsSkeleton />
						</>
					}
				>
					<ServerSectionCards />
				</Suspense>
			</div>
		</div>
	);
}

function DashboardPageLoading() {
	return (
		<LoadingRegion
			data-testid="dashboard-shell"
			label={{
				labelKey: "common.loadingRegions.dashboard",
				labelDefault: "Loading dashboard",
			}}
			className="page-wide flex flex-1 flex-col gap-4 md:gap-6"
			role="status"
		>
			<div className="contents">
				<DashboardHeadingSkeleton aria-hidden="true" />
				<SectionCardsSkeleton aria-hidden="true" />
			</div>
		</LoadingRegion>
	);
}

export default function Page({ params }: { params: Promise<{ locale: string }> }) {
	return (
		<RouteTranslationBoundary
			route="/"
			params={params}
			fallback={<NeutralPageLoading frame="page-wide" />}
		>
			<Suspense fallback={<DashboardPageLoading />}>
				<DashboardPageContent />
			</Suspense>
		</RouteTranslationBoundary>
	);
}
