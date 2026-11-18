"use client";

import { IconRefresh } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { syncOrganizationSeatsAction } from "./actions";

interface SyncSeatsButtonProps {
	organizationId: string;
	organizationName: string;
}

export function SyncSeatsButton({ organizationId, organizationName }: SyncSeatsButtonProps) {
	return (
		<OrganizationSyncSeatsButton
			key={organizationId}
			organizationId={organizationId}
			organizationName={organizationName}
		/>
	);
}

function OrganizationSyncSeatsButton({ organizationId, organizationName }: SyncSeatsButtonProps) {
	const { t } = useTranslate();
	const router = useRouter();
	const [, startTransition] = useTransition();
	const [isPending, setPending] = useState(false);
	const reservation = useRef(false);
	const lifetime = useRef(0);
	const [outcome, setOutcome] = useState<{ success: boolean; message: string } | null>(null);
	// A pending result can settle after replacement commits and before passive cleanup.
	useLayoutEffect(
		() => () => {
			lifetime.current += 1;
		},
		[],
	);

	return (
		<div className="flex max-w-64 flex-col gap-2">
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={isPending}
				aria-busy={isPending}
				aria-label={t("admin.billing.syncSeatsFor", "Sync seats for {organizationName}", {
					organizationName,
				})}
				onClick={async () => {
					if (reservation.current) return;
					reservation.current = true;
					const activeLifetime = lifetime.current;
					setOutcome(null);
					setPending(true);
					let result: Awaited<ReturnType<typeof syncOrganizationSeatsAction>>;
					try {
						result = await syncOrganizationSeatsAction(organizationId);
					} catch {
						result = {
							success: false,
							error: t("admin.billing.failedToSyncSeats", "Failed to sync seats"),
						};
					}
					reservation.current = false;
					setPending(false);
					if (activeLifetime !== lifetime.current) return;
					if (result.success) {
						const message = t("admin.billing.seatsSynced", "Seats synced");
						setOutcome({ success: true, message });
						toast.success(message);
						startTransition(() => router.refresh());
						return;
					}
					const message =
						result.error || t("admin.billing.failedToSyncSeats", "Failed to sync seats");
					setOutcome({ success: false, message });
					toast.error(message);
				}}
			>
				<IconRefresh
					className={`size-4 ${isPending ? "motion-safe:animate-spin" : ""}`}
					aria-hidden="true"
				/>
				{t("admin:admin.billing.syncSeats", "Sync seats")}
			</Button>
			<div
				role="status"
				aria-live="polite"
				className={`whitespace-normal break-words text-xs ${outcome && !outcome.success ? "text-destructive" : "text-muted-foreground"}`}
			>
				{isPending
					? t("admin:admin.billing.syncPending", "Syncing seats for {organizationName}…", {
							organizationName,
						})
					: outcome
						? `${organizationName}: ${outcome.message}`
						: null}
			</div>
		</div>
	);
}
