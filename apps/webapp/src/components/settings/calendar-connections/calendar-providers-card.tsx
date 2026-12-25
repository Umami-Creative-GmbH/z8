"use client";

import { IconBrandGoogle, IconBrandWindows } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import type {
	OwnCalendarConnection,
	OwnCalendarProvider,
} from "@/app/[locale]/(app)/settings/calendar-connections/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useDisplayContext } from "@/hooks/use-display-context";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { formatInstant } from "@/lib/datetime/temporal-format";
import { calendarRequest } from "./calendar-request";
import { ConfirmButton } from "./confirm-button";

const PROVIDER_NAMES = { google: "Google Calendar", microsoft365: "Microsoft 365" } as const;
const PROVIDER_ICONS = { google: IconBrandGoogle, microsoft365: IconBrandWindows } as const;

/** Google and Microsoft 365: connect, turn the sync on and off, disconnect. */
export function CalendarProvidersCard({ providers }: { providers: OwnCalendarProvider[] }) {
	const { t } = useTranslate();
	// A provider that was turned off is still shown while connected, so it can be disconnected.
	const shown = providers.filter((row) => row.available || row.connection);

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>{t("settings.calendarConnections.providers.title", "Your calendars")}</CardTitle>
				<CardDescription>
					{t(
						"settings.calendarConnections.providers.description",
						"Absences are added to your calendar once they are approved, and updated or removed when they change.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{shown.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{t(
							"settings.calendarConnections.providers.none",
							"Your organization does not offer a calendar connection.",
						)}
					</p>
				) : (
					<ul className="divide-y rounded-lg border">
						{shown.map((row) => (
							<ProviderRow key={row.provider} row={row} />
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

function ProviderRow({ row }: { row: OwnCalendarProvider }) {
	const { t } = useTranslate();
	const name = PROVIDER_NAMES[row.provider];
	const Icon = PROVIDER_ICONS[row.provider];

	return (
		<li className="space-y-4 p-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 items-center gap-3">
					<Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
					<div className="min-w-0">
						<p className="font-medium">{name}</p>
						<p className="break-words text-sm text-muted-foreground">
							{row.connection
								? row.connection.account
								: t("settings.calendarConnections.providers.notConnected", "Not connected")}
						</p>
					</div>
				</div>
				<div className="flex flex-wrap gap-2">
					{row.available && (!row.connection || row.connection.needsAttention) ? (
						<Button asChild size="sm" variant={row.connection ? "default" : "outline"}>
							{/* A full page load: the route redirects to the provider's sign-in. */}
							<a
								href={`/api/calendar/oauth/${row.provider}`}
								aria-label={
									row.connection
										? t(
												"settings.calendarConnections.providers.reconnectNamed",
												"Reconnect {provider}",
												{ provider: name },
											)
										: t(
												"settings.calendarConnections.providers.connectNamed",
												"Connect {provider}",
												{ provider: name },
											)
								}
							>
								{row.connection
									? t("settings.calendarConnections.providers.reconnect", "Reconnect")
									: t("settings.calendarConnections.providers.connect", "Connect")}
							</a>
						</Button>
					) : null}
					{row.connection ? <DisconnectButton connection={row.connection} name={name} /> : null}
				</div>
			</div>
			{row.connection ? (
				<ConnectionState connection={row.connection} available={row.available} name={name} />
			) : null}
		</li>
	);
}

function ConnectionState({
	connection,
	available,
	name,
}: {
	connection: OwnCalendarConnection;
	available: boolean;
	name: string;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const display = useDisplayContext();
	const switchId = useId();
	const [pushEnabled, setPushEnabled] = useState(connection.pushEnabled);
	const [pending, setPending] = useState(false);

	const changePush = async (next: boolean) => {
		setPushEnabled(next);
		setPending(true);
		const response = await calendarRequest(`connections/${connection.id}`, "PATCH", {
			pushEnabled: next,
		});
		setPending(false);
		if (response.ok) {
			router.refresh();
			return;
		}
		setPushEnabled(!next);
		toast.error(
			t("settings.calendarConnections.providers.changeFailed", "The change could not be saved."),
		);
	};

	return (
		<div className="space-y-3">
			{!available ? (
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.calendarConnections.providers.turnedOff",
						"Your organization has turned {provider} off. Absences are no longer added.",
						{ provider: name },
					)}
				</p>
			) : null}
			{connection.needsAttention ? (
				<div className="flex flex-wrap items-center gap-2 text-sm">
					<Badge variant="destructive">
						{t("settings.calendarConnections.providers.needsAttention", "Needs attention")}
					</Badge>
					{t(
						"settings.calendarConnections.providers.reconnectHint",
						"The last sync failed. Connect the calendar again.",
					)}
				</div>
			) : null}
			<div className="flex items-center justify-between gap-4">
				<div className="min-w-0">
					<Label htmlFor={switchId} className="leading-snug">
						{t("settings.calendarConnections.providers.push", "Add my absences to this calendar")}
					</Label>
					<p className="text-sm text-muted-foreground">
						{connection.lastSyncAt
							? t("settings.calendarConnections.providers.lastSync", "Last updated {time}", {
									time: formatInstant(
										parseInstant(connection.lastSyncAt),
										display,
										"dateTimeMedium",
									),
								})
							: t(
									"settings.calendarConnections.providers.neverSynced",
									"Absences approved from now on are added.",
								)}
					</p>
				</div>
				<Switch
					id={switchId}
					checked={pushEnabled}
					disabled={pending || !available}
					onCheckedChange={(next) => void changePush(next)}
				/>
			</div>
		</div>
	);
}

function DisconnectButton({
	connection,
	name,
}: {
	connection: OwnCalendarConnection;
	name: string;
}) {
	const { t } = useTranslate();
	const router = useRouter();

	const disconnect = async () => {
		const response = await calendarRequest(`connections/${connection.id}`, "DELETE");
		if (!response.ok) {
			toast.error(
				t(
					"settings.calendarConnections.providers.disconnectFailed",
					"The calendar could not be disconnected.",
				),
			);
			return;
		}
		toast.success(
			t("settings.calendarConnections.providers.disconnected", "Calendar disconnected"),
		);
		router.refresh();
	};

	return (
		<ConfirmButton
			label={t("settings.calendarConnections.providers.disconnect", "Disconnect")}
			accessibleLabel={t(
				"settings.calendarConnections.providers.disconnectNamed",
				"Disconnect {provider}",
				{ provider: name },
			)}
			title={t("settings.calendarConnections.providers.disconnectTitle", "Disconnect {provider}?", {
				provider: name,
			})}
			description={t(
				"settings.calendarConnections.providers.disconnectDescription",
				"New absences are no longer added. Absences already in your calendar stay there and are no longer updated.",
			)}
			onConfirm={disconnect}
		/>
	);
}
