"use client";

import { useTranslate } from "@tolgee/react";
import { useSearchParams } from "next/navigation";
import {
	Activity,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useTransition,
} from "react";
import { useOrganization } from "@/components/providers/organization-context-provider";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient, useSession } from "@/lib/auth-client";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { useRouter } from "@/navigation";
import { useAuditAccess } from "./audit-access";
import { AuditScope, AuditTabScope } from "./audit-scope";

export function AuditWorkspace({
	userId,
	organizationId,
	readId,
	tabs,
}: {
	userId: string;
	organizationId: string;
	readId: string;
	tabs: { value: string; label: string; description: string; panel: ReactNode }[];
}) {
	const { t } = useTranslate();
	const current = useOrganization();
	const session = useSession();
	const access = useAuditAccess(userId, organizationId);
	const [retrying, startRetry] = useTransition();
	const router = useRouter();
	const params = useSearchParams();
	const active = tabs.find((tab) => tab.value === params.get("tab"))?.value ?? "activity";
	const [visited, setVisited] = useState(() => new Set([active]));
	const [retired, setRetired] = useState<ReadonlySet<string>>(() => new Set());
	const live = useRef<string | null>(readId);
	const retiredReads = useRef(new Set<string>());
	const observedRead = useRef<string | null>(null);
	const admitted = useRef(false);
	const [dataArrival, setDataArrival] = useState({ readId, dataId: readId });
	if (dataArrival.readId !== readId) {
		setDataArrival({
			readId,
			dataId: retired.has(dataArrival.readId) ? readId : dataArrival.dataId,
		});
	}
	const matches =
		current.userId === userId &&
		current.activeOrganizationId === organizationId &&
		session.data?.user.id === userId &&
		session.data?.session.activeOrganizationId === organizationId;
	const ready = matches && !session.isPending && !current.isLoading && !current.error;
	useLayoutEffect(() => {
		let disposed = false;
		queueMicrotask(() => {
			if (!disposed) observedRead.current = readId;
		});
		if (retiredReads.current.has(readId)) setRetired((previous) => new Set([...previous, readId]));
		return () => {
			disposed = true;
			live.current = null;
			if (observedRead.current === readId) {
				retiredReads.current.add(readId);
				setRetired((previous) =>
					previous.has(readId) ? previous : new Set([...previous, readId]),
				);
			}
		};
	}, [readId]);
	useEffect(() => {
		function retire() {
			live.current = null;
			setRetired((previous) => (previous.has(readId) ? previous : new Set([...previous, readId])));
		}
		live.current = ready && !retired.has(readId) ? readId : null;
		if (ready) admitted.current = true;
		if ((!matches && !session.isPending) || (session.isPending && admitted.current)) retire();
		return authClient.$store.atoms.session.subscribe((value) => {
			if (
				(value.isPending && admitted.current) ||
				(value.data
					? value.data.user.id !== userId ||
						value.data.session.activeOrganizationId !== organizationId
					: !value.isPending)
			)
				retire();
		});
	}, [ready, matches, session.isPending, userId, organizationId, readId, retired]);
	const visible = ready && !retired.has(readId);
	function select(value: unknown) {
		if (typeof value !== "string") return;
		setVisited((previous) => new Set([...previous, active, value]));
		const url = new URL(window.location.href);
		url.searchParams.set("tab", value);
		window.history.pushState(null, "", url.pathname + url.search + url.hash);
	}
	function refreshScope() {
		void current.refetch();
		router.refresh();
	}
	if (access.refusal) {
		return (
			<div role="alert" className="space-y-3 p-4 md:p-6">
				<p>{actionErrorMessage(t, access.refusal)}</p>
				<Button
					variant="outline"
					disabled={retrying}
					onClick={() => {
						if (visible) startRetry(() => access.retry(() => live.current === readId));
						else refreshScope();
					}}
				>
					{t("common.retry", "Retry")}
				</Button>
			</div>
		);
	}
	return (
		<AuditScope
			value={{
				userId,
				organizationId,
				readId,
				dataId: dataArrival.dataId,
				active: visible,
				current: () => live.current === readId && access.current(),
				readAccess: access,
			}}
		>
			{!visible && (
				<div role="status" className="space-y-3 p-4 md:p-6">
					<p>
						{t(
							"settings.auditExport.scopeUnavailable",
							"Confirm the current organization before continuing with audit settings.",
						)}
					</p>
					<Button variant="outline" onClick={refreshScope}>
						{t("common.retry", "Retry")}
					</Button>
				</div>
			)}
			<Activity mode={visible ? "visible" : "hidden"}>
				<section
					aria-label={t("settings.auditExport.workspace", "Audit settings workspace")}
					className="min-w-0 space-y-6 p-4 md:p-6"
				>
					<div className="flex flex-wrap items-start justify-between gap-4">
						<p className="max-w-2xl text-sm text-muted-foreground">
							{tabs.find((tab) => tab.value === active)?.description}
						</p>
						{active !== "packages" && (
							<Button onClick={() => select("packages")}>
								{t("settings.auditExport.generatePackage", "Generate audit package")}
							</Button>
						)}
					</div>
					<Tabs value={active} onValueChange={select} className="min-w-0 gap-6">
						<TabsList aria-label={t("settings.navigation.audit.title", "Audit")}>
							{tabs.map((tab) => (
								<TabsTrigger value={tab.value} key={tab.value}>
									{tab.label}
								</TabsTrigger>
							))}
						</TabsList>
						{tabs.map((tab) => (
							<TabsContent value={tab.value} key={tab.value} keepMounted>
								<AuditTabScope active={active === tab.value}>
									{active === tab.value || visited.has(tab.value) ? tab.panel : null}
								</AuditTabScope>
							</TabsContent>
						))}
					</Tabs>
				</section>
			</Activity>
		</AuditScope>
	);
}
