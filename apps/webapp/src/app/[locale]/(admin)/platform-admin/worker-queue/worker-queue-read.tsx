"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { createContext, use, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/auth-client";
import type { ServerActionResult } from "@/lib/effect/result";
import { getWorkerQueueSnapshot, type WorkerQueueSnapshot } from "./actions";
import { WorkerQueueView } from "./worker-queue-view";

const ReadContext = createContext({ contextKey: "", refresh: () => {} });
export const useWorkerQueueContext = () => use(ReadContext);

function isAccessRefusal(result: ServerActionResult<WorkerQueueSnapshot>) {
	return (
		!result.success &&
		(result.code === "AuthorizationError" || result.code === "AuthenticationError")
	);
}

type RouteRefusal = {
	result: ServerActionResult<WorkerQueueSnapshot>;
	id: symbol;
	sessionId: string | null;
};

type QueueReadResult = {
	result: ServerActionResult<WorkerQueueSnapshot>;
	refusalId: symbol | null;
};

export function WorkerQueueRead({
	initialResult,
	locale,
}: {
	initialResult: ServerActionResult<WorkerQueueSnapshot>;
	locale: string;
}) {
	const { data, isPending, isRefetching, error } = useSession();
	const sessionPending = isPending || isRefetching;
	const { t } = useTranslate();
	const [refusal, setRefusal] = useState<RouteRefusal | null>(null);
	// A hidden or pending view cannot rely on its effects to remember the refused arrival.
	if (isAccessRefusal(initialResult) && refusal?.result !== initialResult) {
		setRefusal({ result: initialResult, id: Symbol(), sessionId: data?.session.id ?? null });
	}
	// Organization roles never admit a platform administrator. Pending retained sessions are not current.
	// The canonical session resolver and server guard own bans and expiry, including expired bans.
	if (sessionPending || error || !data?.user || data.user.role !== "admin") {
		return (
			<div className="space-y-4 p-4 md:p-6">
				<h1 className="text-2xl font-semibold">
					{t("settings.workerQueue.title", "Worker Queue")}
				</h1>
				<p role="status">
					{sessionPending
						? t("common.loading", "Loading…")
						: t("settings.workerQueue.accessRequired", "Platform administrator access required")}
				</p>
			</div>
		);
	}
	const contextKey = `${data.user.id}:${data.session.id}:${data.session.activeOrganizationId ?? ""}`;
	return (
		<QueueReadTask
			key={contextKey}
			contextKey={contextKey}
			userId={data.user.id}
			sessionId={data.session.id}
			initialResult={initialResult}
			refusal={!refusal?.sessionId || refusal.sessionId === data.session.id ? refusal : null}
			locale={locale}
		/>
	);
}

function QueueReadTask({
	initialResult,
	refusal,
	locale,
	contextKey,
	userId,
	sessionId,
}: {
	initialResult: ServerActionResult<WorkerQueueSnapshot>;
	refusal: RouteRefusal | null;
	locale: string;
	contextKey: string;
	userId: string;
	sessionId: string;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const queryKey = useMemo(() => ["worker-queue-read", userId, sessionId], [userId, sessionId]);
	const refusalId = refusal?.id ?? null;
	const previousArrival = useRef(initialResult);
	const belongsToLogin = ({ scope }: WorkerQueueSnapshot) =>
		scope.userId === userId && scope.sessionId === sessionId;
	const query = useQuery<QueueReadResult>({
		queryKey,
		queryFn: async ({ signal }) => {
			const result = await getWorkerQueueSnapshot(sessionId);
			// The public action transport keeps running; a retired observer cannot adopt its late result.
			if (signal.aborted) throw new Error("Retired worker queue read");
			if (result.success && !belongsToLogin(result.data))
				throw new Error("Worker queue snapshot belongs to another login");
			if (!result.success && !isAccessRefusal(result)) throw new Error(result.error);
			return { result, refusalId };
		},
		initialData:
			initialResult.success && belongsToLogin(initialResult.data)
				? { result: initialResult, refusalId: null }
				: undefined,
		enabled: false,
		retry: false,
	});
	useLayoutEffect(() => {
		if (!refusal || queryClient.getQueryData<QueueReadResult>(queryKey)?.refusalId === refusal.id)
			return;
		// A refused route response retires both the saved snapshot and any earlier in-flight read.
		void queryClient.cancelQueries({ queryKey, exact: true });
		queryClient.setQueryData(queryKey, { result: refusal.result, refusalId: refusal.id });
	}, [queryClient, queryKey, refusal]);
	useEffect(() => {
		if (previousArrival.current === initialResult) return;
		previousArrival.current = initialResult;
		void query.refetch();
	}, [initialResult, query.refetch]);
	const refresh = () => {
		void query.refetch();
	};
	const current = query.data;
	const stats =
		current?.result.success && (!refusalId || current.refusalId === refusalId)
			? current.result.data.stats
			: undefined;
	return (
		<ReadContext value={{ contextKey, refresh }}>
			<div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 md:px-6">
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.workerQueue.platformScope",
						"Platform-wide background jobs · timestamps in UTC",
					)}
				</p>
				<Button variant="outline" onClick={refresh} disabled={query.isFetching}>
					{query.isFetching
						? t("common.loading", "Loading…")
						: query.error || !stats
							? t("common.retry", "Retry")
							: t("common.refresh", "Refresh")}
				</Button>
			</div>
			{query.error || !stats ? (
				<p role="alert" className="px-4 py-3 text-destructive md:px-6">
					{t("settings.workerQueue.loadError", "Failed to load queue status")}
					{stats
						? ` · ${t("settings.workerQueue.retained", "Showing the last successful read")}`
						: null}
				</p>
			) : null}
			{stats ? (
				<WorkerQueueView stats={stats} locale={locale} />
			) : (
				<h1 className="p-4 text-2xl font-semibold md:p-6">
					{t("settings.workerQueue.title", "Worker Queue")}
				</h1>
			)}
		</ReadContext>
	);
}
