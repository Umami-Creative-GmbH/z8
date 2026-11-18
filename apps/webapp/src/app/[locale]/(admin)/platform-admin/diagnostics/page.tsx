import { connection } from "next/server";
import { Suspense } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { requirePlatformAdminSession } from "@/lib/effect/services/platform-admin.service";
import { collectPlatformDiagnostics } from "@/lib/platform-diagnostics";
import { getTranslate } from "@/tolgee/server";
import { DiagnosticsClient } from "./diagnostics-client";

export default function PlatformDiagnosticsPage() {
	return (
		<Suspense fallback={<PlatformDiagnosticsPageLoading />}>
			<PlatformDiagnosticsPageContent />
		</Suspense>
	);
}

export async function PlatformDiagnosticsPageContent() {
	const admin = await requirePlatformAdminSession();
	// Diagnostics Effect runtime performs synchronous current-time work and must execute per request outside prerendered shell.
	await connection();
	const snapshot = await collectPlatformDiagnostics().catch(() => null);

	return (
		<DiagnosticsClient
			initialSnapshot={snapshot}
			adminUserId={admin.userId}
			adminSessionId={admin.sessionId}
		/>
	);
}

async function PlatformDiagnosticsPageLoading() {
	const t = await getTranslate();
	return (
		<LoadingRegion
			className="space-y-10"
			role="status"
			label={{
				labelKey: "common.loadingRegions.deploymentDiagnostics",
				labelDefault: "Loading deployment diagnostics",
			}}
		>
			<PageHeader title={t("admin:admin.diagnostics.title", "Deployment Diagnostics")} />
			<div className="space-y-6">
				<Card>
					<CardHeader className="space-y-2">
						<Skeleton aria-hidden="true" className="h-6 w-52" />
						<Skeleton aria-hidden="true" className="h-4 w-80 max-w-full" />
					</CardHeader>
					<CardContent>
						<Skeleton aria-hidden="true" className="h-16 w-full" />
					</CardContent>
				</Card>
				<div className="grid gap-6 xl:grid-cols-2">
					{["configuration", "health"].map((key) => (
						<Card key={key}>
							<CardHeader className="space-y-2">
								<Skeleton aria-hidden="true" className="h-5 w-40" />
								<Skeleton aria-hidden="true" className="h-4 w-64 max-w-full" />
							</CardHeader>
							<CardContent className="space-y-3">
								<Skeleton aria-hidden="true" className="h-12 w-full" />
								<Skeleton aria-hidden="true" className="h-12 w-full" />
							</CardContent>
						</Card>
					))}
				</div>
			</div>
		</LoadingRegion>
	);
}
