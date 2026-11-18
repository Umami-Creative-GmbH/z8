import { connection } from "next/server";
import { Suspense } from "react";
import { LocalizedLoadingLabel } from "@/components/shells/localized-loading-label";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { getRequestSession } from "@/lib/auth/request-session";
import { requirePlatformAdmin } from "@/lib/effect/services/platform-admin.service";
import { getWorkerQueueStats } from "./actions";
import { WorkerQueueRead } from "./worker-queue-read";

async function WorkerQueueContent({ params }: WorkerQueuePageProps) {
	const { locale } = await params;
	await requirePlatformAdmin();
	const session = await getRequestSession();
	await connection();
	const statsResult = await getWorkerQueueStats();
	const initialContextKey = `${session?.user.id}:${session?.session.id}:${session?.session.activeOrganizationId ?? ""}`;
	return (
		<WorkerQueueRead
			initialResult={statsResult}
			initialContextKey={initialContextKey}
			locale={locale}
		/>
	);
}

function WorkerQueueLoading() {
	const QUEUE_LOADING_KEYS = ["waiting", "active", "completed", "failed", "delayed", "queue-state"];
	const RELIABILITY_LOADING_KEYS = ["success-rate", "failed-runs", "stale-jobs", "avg-duration"];

	return (
		<LoadingRegion
			aria-busy="true"
			label={{
				labelKey: "common.loadingRegions.workerQueue",
				labelDefault: "Loading worker queue",
			}}
			className="flex flex-1 flex-col gap-6 p-4 md:p-6"
			role="status"
		>
			<LocalizedLoadingLabel
				translationKey="common:loading.workerQueue"
				fallback="Loading worker queue"
			/>
			<div className="space-y-2">
				<h1 className="text-2xl font-semibold">
					<LocalizedLoadingLabel
						translationKey="settings:workerQueue.title"
						fallback="Worker Queue"
					/>
				</h1>
				<Skeleton aria-hidden="true" className="h-4 w-96 max-w-full" />
			</div>

			<section>
				<Skeleton aria-hidden="true" className="h-6 w-32 mb-4" />
				<div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
					{QUEUE_LOADING_KEYS.map((key) => (
						<Card key={key}>
							<CardHeader className="pb-2">
								<Skeleton aria-hidden="true" className="h-4 w-24" />
							</CardHeader>
							<CardContent>
								<Skeleton aria-hidden="true" className="h-8 w-16" />
								<Skeleton aria-hidden="true" className="h-3 w-32 mt-2" />
							</CardContent>
						</Card>
					))}
				</div>
			</section>

			<section>
				<Skeleton aria-hidden="true" className="h-6 w-36 mb-4" />
				<div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
					{RELIABILITY_LOADING_KEYS.map((key) => (
						<Card key={key}>
							<CardHeader className="pb-2">
								<Skeleton aria-hidden="true" className="h-4 w-24" />
							</CardHeader>
							<CardContent>
								<Skeleton aria-hidden="true" className="h-8 w-16" />
								<Skeleton aria-hidden="true" className="h-3 w-32 mt-2" />
							</CardContent>
						</Card>
					))}
				</div>
				<div className="grid gap-4 lg:grid-cols-2 mt-4">
					<Card>
						<CardHeader>
							<Skeleton aria-hidden="true" className="h-5 w-36" />
							<Skeleton aria-hidden="true" className="h-4 w-64 max-w-full" />
						</CardHeader>
						<CardContent>
							<Skeleton aria-hidden="true" className="h-[300px] w-full" />
						</CardContent>
					</Card>
					<Card>
						<CardHeader>
							<Skeleton aria-hidden="true" className="h-5 w-36" />
							<Skeleton aria-hidden="true" className="h-4 w-64 max-w-full" />
						</CardHeader>
						<CardContent>
							<Skeleton aria-hidden="true" className="h-[300px] w-full" />
						</CardContent>
					</Card>
				</div>
				<Card className="mt-4">
					<CardHeader>
						<Skeleton aria-hidden="true" className="h-5 w-28" />
						<Skeleton aria-hidden="true" className="h-4 w-72 max-w-full" />
					</CardHeader>
					<CardContent>
						<Skeleton aria-hidden="true" className="h-32 w-full" />
					</CardContent>
				</Card>
			</section>

			<section>
				<Skeleton aria-hidden="true" className="h-6 w-40 mb-4" />
				<Card>
					<CardHeader>
						<Skeleton aria-hidden="true" className="h-4 w-64 max-w-full" />
					</CardHeader>
					<CardContent>
						<Skeleton aria-hidden="true" className="h-32 w-full" />
					</CardContent>
				</Card>
			</section>
		</LoadingRegion>
	);
}

type WorkerQueuePageProps = {
	params: Promise<{ locale: string }>;
};

export default function WorkerQueuePage(props: WorkerQueuePageProps) {
	return (
		<Suspense fallback={<WorkerQueueLoading />}>
			<WorkerQueueContent {...props} />
		</Suspense>
	);
}
