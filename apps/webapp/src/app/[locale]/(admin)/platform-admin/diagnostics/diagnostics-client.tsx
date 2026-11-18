"use client";

import {
	IconAlertTriangle,
	IconCheck,
	IconKey,
	IconLoader2,
	IconRefresh,
	IconX,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useReducer, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { useSession } from "@/lib/auth-client";
import type {
	DiagnosticsItem,
	DiagnosticsStatus,
	PlatformDiagnosticsSnapshot,
} from "@/lib/platform-diagnostics";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { cn } from "@/lib/utils";
import type { PlatformKeyManagerEncryptionResult } from "@/lib/vault/platform-key-manager";
import { Link } from "@/navigation";
import {
	refreshPlatformDiagnosticsAction,
	testPlatformKeyManagerEncryptionAction,
} from "./actions";
import { EmailTestForm } from "./email-test-form";
import { useDiagnosticsOperation } from "./use-diagnostics-operation";

const statusStyles: Record<DiagnosticsStatus, string> = {
	healthy: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
	warning: "border-amber-500/40 text-amber-700 dark:text-amber-400",
	error: "border-red-500/40 text-red-700 dark:text-red-400",
	disabled: "border-muted-foreground/30 text-muted-foreground",
};

function StatusIcon({ status }: { status: DiagnosticsStatus }) {
	if (status === "healthy") {
		return <IconCheck className="size-3" aria-hidden="true" />;
	}

	if (status === "error") {
		return <IconX className="size-3" aria-hidden="true" />;
	}

	return <IconAlertTriangle className="size-3" aria-hidden="true" />;
}

function StatusBadge({
	status,
	label,
	showLabel = true,
}: {
	status: DiagnosticsStatus;
	label: string;
	showLabel?: boolean;
}) {
	return (
		<Badge variant="outline" className={cn("capitalize", statusStyles[status])}>
			<StatusIcon status={status} />
			{showLabel ? label : <span className="sr-only">{label}</span>}
		</Badge>
	);
}

function DiagnosticsItemRow({ item, statusLabel }: { item: DiagnosticsItem; statusLabel: string }) {
	return (
		<div className="flex flex-col gap-3 border-b py-4 last:border-b-0 sm:flex-row sm:items-start sm:justify-between">
			<div className="min-w-0 space-y-1 sm:flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<h3 className="text-sm font-medium">{item.title}</h3>
					<StatusBadge status={item.status} label={statusLabel} showLabel={false} />
				</div>
				{item.description ? (
					<p className="wrap-break-words text-sm text-muted-foreground">{item.description}</p>
				) : null}
				{item.actionHref && item.actionLabel ? (
					<Link href={item.actionHref} className="text-sm font-medium text-primary hover:underline">
						{item.actionLabel}
					</Link>
				) : null}
			</div>
			<div className="min-w-0 break-words font-mono text-sm tabular-nums text-muted-foreground sm:w-2/5 sm:shrink-0 sm:text-right">
				{item.value}
			</div>
		</div>
	);
}

function DiagnosticsSection({
	title,
	description,
	items,
	statusLabels,
}: {
	title: string;
	description: string;
	items: DiagnosticsItem[];
	statusLabels: Record<DiagnosticsStatus, string>;
}) {
	const { t } = useTranslate();
	return (
		<Card className="shadow-none">
			<CardHeader>
				<h2 className="font-semibold">{title}</h2>
				<CardDescription>{description}</CardDescription>
			</CardHeader>
			<CardContent>
				{items.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{t("admin:admin.diagnostics.noEvidence", "No diagnostic evidence was returned.")}
					</p>
				) : null}
				{items.map((item) => (
					<DiagnosticsItemRow
						key={item.title}
						item={item}
						statusLabel={statusLabels[item.status]}
					/>
				))}
			</CardContent>
		</Card>
	);
}

type DiagnosticsTranslate = ReturnType<typeof useTranslate>["t"];

type DiagnosticsClientState = {
	snapshot: PlatformDiagnosticsSnapshot | null;
	error: string | null;
	encryptionResult: PlatformKeyManagerEncryptionResult | null;
	encryptionError: string | null;
};
type DiagnosticsClientAction =
	| { type: "refreshStarted" }
	| { type: "refreshSucceeded"; snapshot: PlatformDiagnosticsSnapshot }
	| { type: "refreshFailed"; error: string }
	| { type: "encryptionStarted" }
	| { type: "encryptionSucceeded"; result: PlatformKeyManagerEncryptionResult }
	| { type: "encryptionFailed"; error: string };
function diagnosticsClientReducer(
	state: DiagnosticsClientState,
	action: DiagnosticsClientAction,
): DiagnosticsClientState {
	switch (action.type) {
		case "refreshStarted":
			return { ...state, error: null };
		case "refreshSucceeded":
			return { ...state, snapshot: action.snapshot };
		case "refreshFailed":
			return { ...state, error: action.error };
		case "encryptionStarted":
			return { ...state, encryptionError: null };
		case "encryptionSucceeded":
			return { ...state, encryptionResult: action.result };
		case "encryptionFailed":
			return { ...state, encryptionError: action.error };
	}
}

function DiagnosticsOverviewCard({
	snapshot,
	statusLabels,
	isRefreshPending,
	error,
	onRefresh,
	t,
}: {
	snapshot: PlatformDiagnosticsSnapshot | null;
	statusLabels: Record<DiagnosticsStatus, string>;
	isRefreshPending: boolean;
	error: string | null;
	onRefresh: () => void;
	t: DiagnosticsTranslate;
}) {
	return (
		<Card className="shadow-none" aria-busy={isRefreshPending}>
			<CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-2">
					<div className="flex flex-wrap items-center gap-3">
						<h2 className="font-semibold">
							{t("admin:admin.diagnostics.overallStatus", "Overall status")}
						</h2>
						{snapshot ? (
							<StatusBadge
								status={snapshot.overallStatus}
								label={statusLabels[snapshot.overallStatus]}
							/>
						) : (
							<Badge variant="outline">{t("admin:admin.diagnostics.unknown", "Unknown")}</Badge>
						)}
					</div>
					<CardDescription>
						{snapshot
							? t(
									"admin:admin.diagnostics.clientDescription",
									"Safe platform configuration and app-level service health. Last refreshed {date}.",
									{ date: snapshot.fetchedAt },
								)
							: t(
									"admin:admin.diagnostics.notLoaded",
									"Diagnostics have not been loaded for this session. Refresh to inspect current evidence.",
								)}
					</CardDescription>
					<output className="sr-only" aria-live="polite">
						{isRefreshPending
							? t("admin:admin.diagnostics.refreshing", "Refreshing diagnostics…")
							: snapshot
								? t(
										"admin:admin.diagnostics.statusAnnouncement",
										"Diagnostics status {status}. Last refreshed {date}.",
										{
											status: statusLabels[snapshot.overallStatus],
											date: snapshot.fetchedAt,
										},
									)
								: ""}
					</output>
				</div>
				<Button
					onClick={onRefresh}
					disabled={isRefreshPending}
					aria-label={t("admin:admin.diagnostics.actions.refresh", "Refresh diagnostics")}
				>
					{isRefreshPending ? (
						<IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
					) : (
						<IconRefresh className="mr-2 size-4" aria-hidden="true" />
					)}
					{t("admin:admin.diagnostics.actions.refresh", "Refresh diagnostics")}
				</Button>
			</CardHeader>
			{error ? (
				<CardContent>
					<div
						className="rounded-lg border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm text-red-700 dark:text-red-400"
						role="alert"
						aria-live="polite"
					>
						{error}
						{snapshot ? (
							<p className="mt-1">
								{t(
									"admin:admin.diagnostics.retained",
									"Showing the last successful snapshot. Refresh to check current health.",
								)}
							</p>
						) : null}
						<Button
							variant="outline"
							className="mt-3 block"
							onClick={onRefresh}
							disabled={isRefreshPending}
						>
							{t("common.retry", "Retry")}
						</Button>
					</div>
				</CardContent>
			) : null}
		</Card>
	);
}

function KeyManagerEncryptionCard({
	encryptionResult,
	encryptionError,
	encryptionStatusLabel,
	encryptionLiveStatus,
	isEncryptionPending,
	onTestEncryption,
	t,
}: {
	encryptionResult: PlatformKeyManagerEncryptionResult | null;
	encryptionError: string | null;
	encryptionStatusLabel: string;
	encryptionLiveStatus: string;
	isEncryptionPending: boolean;
	onTestEncryption: () => void;
	t: DiagnosticsTranslate;
}) {
	return (
		<Card className="shadow-none">
			<CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-2">
					<h2 className="flex items-center gap-2 font-semibold">
						<IconKey className="size-5 text-primary" aria-hidden="true" />
						{t("admin:admin.diagnostics.keyManager.title", "Scaleway Key Manager Encryption")}
					</h2>
					<CardDescription>
						{t(
							"admin:admin.diagnostics.keyManager.description",
							"Run an end-to-end platform key encrypt/decrypt test.",
						)}
					</CardDescription>
					<output className="sr-only" aria-live="polite">
						{encryptionLiveStatus}
					</output>
				</div>
				<Button
					onClick={onTestEncryption}
					disabled={isEncryptionPending}
					aria-label={t("admin:admin.diagnostics.keyManager.actions.test", "Test encryption")}
				>
					{isEncryptionPending ? (
						<IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
					) : (
						<IconKey className="mr-2 size-4" aria-hidden="true" />
					)}
					{t("admin:admin.diagnostics.keyManager.actions.test", "Test encryption")}
				</Button>
			</CardHeader>
			{encryptionError ? (
				<CardContent>
					<div
						className="rounded-lg border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm text-red-700 dark:text-red-400"
						role="alert"
						aria-live="polite"
					>
						{encryptionError}
					</div>
				</CardContent>
			) : null}
			{encryptionResult ? (
				<CardContent className="space-y-4">
					<Badge
						variant="outline"
						className={cn(
							encryptionResult.matches
								? "border-emerald-500/40 text-emerald-700 dark:text-emerald-400"
								: "border-amber-500/40 text-amber-700 dark:text-amber-400",
						)}
					>
						{encryptionStatusLabel}
					</Badge>
					<dl className="grid gap-3 text-sm sm:grid-cols-2">
						<div className="space-y-1 rounded-lg border p-3">
							<dt className="text-muted-foreground">
								{t("admin:admin.diagnostics.keyManager.input", "Input")}
							</dt>
							<dd className="wrap-break-words font-mono">{encryptionResult.input}</dd>
						</div>
						<div className="space-y-1 rounded-lg border p-3">
							<dt className="text-muted-foreground">
								{t("admin:admin.diagnostics.keyManager.output", "Output")}
							</dt>
							<dd className="wrap-break-words font-mono">{encryptionResult.output}</dd>
						</div>
						<div className="space-y-1 rounded-lg border p-3">
							<dt className="text-muted-foreground">
								{t("admin:admin.diagnostics.keyManager.platformKeyId", "Platform key ID")}
							</dt>
							<dd className="wrap-break-words font-mono">{encryptionResult.platformKeyId}</dd>
						</div>
						<div className="space-y-1 rounded-lg border p-3">
							<dt className="text-muted-foreground">
								{t("admin:admin.diagnostics.keyManager.keyStatus", "Key status")}
							</dt>
							<dd>
								{encryptionResult.keyStatus === "created"
									? t(
											"admin:admin.diagnostics.keyManager.keyStatus.created",
											"Created new platform key",
										)
									: t(
											"admin:admin.diagnostics.keyManager.keyStatus.reused",
											"Reused existing platform key",
										)}
							</dd>
						</div>
						<div className="space-y-1 rounded-lg border p-3 sm:col-span-2">
							<dt className="text-muted-foreground">
								{t("admin:admin.diagnostics.keyManager.ciphertextPreview", "Ciphertext preview")}
							</dt>
							<dd className="wrap-break-words font-mono">{encryptionResult.ciphertextPreview}</dd>
						</div>
					</dl>
				</CardContent>
			) : null}
		</Card>
	);
}

function RecommendedActionsCard({ actions, t }: { actions: string[]; t: DiagnosticsTranslate }) {
	return (
		<Card className="border-amber-500/30 bg-amber-500/5">
			<CardHeader>
				<h2 className="font-semibold">
					{t("admin:admin.diagnostics.recommendedActions.title", "Recommended Actions")}
				</h2>
				<CardDescription>
					{t(
						"admin:admin.diagnostics.recommendedActions.description",
						"Resolve these items to return diagnostics to a healthy state.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<ul className="space-y-2 text-sm">
					{actions.map((action) => (
						<li key={action} className="flex gap-2">
							<IconAlertTriangle
								className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
								aria-hidden="true"
							/>
							<span>{action}</span>
						</li>
					))}
				</ul>
			</CardContent>
		</Card>
	);
}

export function DiagnosticsClient({
	initialSnapshot,
	adminUserId,
	adminSessionId,
}: {
	initialSnapshot: PlatformDiagnosticsSnapshot | null;
	adminUserId: string;
	adminSessionId: string;
}) {
	const { t } = useTranslate();
	const { data: session, isPending } = useSession();
	const admitted = !!session && session.user.id === adminUserId && session.user.role === "admin";
	const scope = admitted
		? `${session.session.id}:${session.session.activeOrganizationId ?? ""}`
		: "denied";
	const [arrival, setArrival] = useState({
		scope,
		generation: 0,
		initialized: !!session || !isPending,
	});
	if (arrival.scope !== scope || (!arrival.initialized && !isPending)) {
		setArrival({
			scope,
			generation: arrival.initialized ? arrival.generation + 1 : 0,
			initialized: !!session || !isPending,
		});
	}
	const canSeedSnapshot = arrival.generation === 0 && session?.session.id === adminSessionId;
	return (
		<div className="mx-auto max-w-6xl space-y-8">
			<PageHeader
				title={t("admin:admin.diagnostics.title", "Deployment Diagnostics")}
				scope={t("admin:admin.diagnostics.scope", "Platform administration · Deployment")}
				description={t(
					"admin:admin.diagnostics.description",
					"Safe platform configuration and app-only deployment health checks.",
				)}
			/>
			{admitted ? (
				<DiagnosticsWorkspace
					key={`${scope}:${arrival.generation}`}
					initialSnapshot={canSeedSnapshot ? initialSnapshot : null}
					adminEmail={session.user.email}
				/>
			) : (
				<p role="status" className="text-sm text-muted-foreground">
					{isPending
						? t("admin:admin.diagnostics.checkingAccess", "Checking platform access…")
						: t("admin:admin.diagnostics.accessRequired", "Platform admin access required")}
				</p>
			)}
		</div>
	);
}

function DiagnosticsWorkspace({
	initialSnapshot,
	adminEmail,
}: {
	initialSnapshot: PlatformDiagnosticsSnapshot | null;
	adminEmail: string;
}) {
	const { t } = useTranslate();
	const [state, dispatch] = useReducer(diagnosticsClientReducer, {
		snapshot: null,
		error: null,
		encryptionResult: null,
		encryptionError: null,
	});
	const snapshot = state.snapshot ?? initialSnapshot;
	const [isRefreshPending, startRefreshTransition] = useTransition();
	const [isEncryptionPending, startEncryptionTransition] = useTransition();
	const refreshOperation = useDiagnosticsOperation();
	const encryptionOperation = useDiagnosticsOperation();
	const statusLabels: Record<DiagnosticsStatus, string> = {
		healthy: t("admin:admin.diagnostics.status.healthy", "Healthy"),
		warning: t("admin:admin.diagnostics.status.warning", "Warning"),
		error: t("admin:admin.diagnostics.status.error", "Error"),
		disabled: t("admin:admin.diagnostics.status.disabled", "Disabled"),
	};
	const encryptionStatusLabel = state.encryptionResult?.matches
		? t("admin:admin.diagnostics.keyManager.result.match", "Input and output match")
		: t("admin:admin.diagnostics.keyManager.result.mismatch", "Input and output differ");
	const encryptionLiveStatus = isEncryptionPending
		? t("admin:admin.diagnostics.keyManager.status.pending", "Encryption test is running.")
		: state.encryptionResult
			? encryptionStatusLabel
			: "";

	function refreshDiagnostics() {
		const arrival = refreshOperation.reserve();
		if (!arrival) return;
		dispatch({ type: "refreshStarted" });
		startRefreshTransition(() =>
			runWithCleanup(async () => {
				const result = await refreshPlatformDiagnosticsAction().catch(() => null);
				if (!refreshOperation.isCurrent(arrival)) return;
				if (!result) {
					dispatch({
						type: "refreshFailed",
						error: t(
							"admin:admin.diagnostics.refreshFailed",
							"Could not refresh diagnostics. The previous snapshot is kept.",
						),
					});
					return;
				}

				if (result.success) {
					dispatch({ type: "refreshSucceeded", snapshot: result.data });
					return;
				}

				dispatch({ type: "refreshFailed", error: result.error });
			}, refreshOperation.release),
		);
	}

	function testEncryption() {
		const arrival = encryptionOperation.reserve();
		if (!arrival) return;
		dispatch({ type: "encryptionStarted" });
		startEncryptionTransition(() =>
			runWithCleanup(async () => {
				const result = await testPlatformKeyManagerEncryptionAction().catch(() => null);
				if (!encryptionOperation.isCurrent(arrival)) return;
				if (!result) {
					dispatch({
						type: "encryptionFailed",
						error: t(
							"admin:admin.diagnostics.keyManager.failed",
							"Could not complete the encryption test. Try again.",
						),
					});
					return;
				}

				if (result.success) {
					dispatch({ type: "encryptionSucceeded", result: result.data });
					return;
				}

				dispatch({ type: "encryptionFailed", error: result.error });
			}, encryptionOperation.release),
		);
	}

	return (
		<div className="space-y-6">
			<DiagnosticsOverviewCard
				snapshot={snapshot}
				statusLabels={statusLabels}
				isRefreshPending={isRefreshPending || refreshOperation.pending}
				error={state.error}
				onRefresh={refreshDiagnostics}
				t={t}
			/>

			{snapshot ? (
				<div className="grid gap-6 xl:grid-cols-2">
					<DiagnosticsSection
						title={t(
							"admin:admin.diagnostics.sections.configuration.title",
							"Platform Configuration",
						)}
						description={t(
							"admin:admin.diagnostics.sections.configuration.description",
							"Safe deployment configuration states. Secret values are never shown.",
						)}
						items={snapshot.configuration}
						statusLabels={statusLabels}
					/>
					<DiagnosticsSection
						title={t("admin:admin.diagnostics.sections.health.title", "Service Health")}
						description={t(
							"admin:admin.diagnostics.sections.health.description",
							"App-only checks for infrastructure dependencies used by the webapp.",
						)}
						items={snapshot.health}
						statusLabels={statusLabels}
					/>
				</div>
			) : null}

			{snapshot && snapshot.recommendedActions.length > 0 ? (
				<RecommendedActionsCard actions={snapshot.recommendedActions} t={t} />
			) : null}

			<EmailTestForm adminEmail={adminEmail} />

			{snapshot?.secretStoreProvider === "scaleway" ? (
				<KeyManagerEncryptionCard
					encryptionResult={state.encryptionResult}
					encryptionError={state.encryptionError}
					encryptionStatusLabel={encryptionStatusLabel}
					encryptionLiveStatus={encryptionLiveStatus}
					isEncryptionPending={isEncryptionPending || encryptionOperation.pending}
					onTestEncryption={testEncryption}
					t={t}
				/>
			) : null}
		</div>
	);
}
