"use client";

import { IconCheck, IconCopy, IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import type {
	CalendarFeed,
	OwnCalendarConnectionsData,
} from "@/app/[locale]/(app)/settings/calendar-connections/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useDisplayContext } from "@/hooks/use-display-context";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { formatInstant } from "@/lib/datetime/temporal-format";
import { calendarRequest } from "./calendar-request";
import { ConfirmButton } from "./confirm-button";

/** A feed address the server just issued: the only time it exists outside a calendar app. */
type IssuedAddress = { feedId: string; url: string };

/** Creates a feed; an address comes back only on success. */
function useCreateFeed() {
	const { t } = useTranslate();
	const router = useRouter();
	const [creating, setCreating] = useState(false);
	const [issued, setIssued] = useState<IssuedAddress | null>(null);

	const create = async (feed: { feedType: "user" } | { feedType: "team"; teamId: string }) => {
		setCreating(true);
		const response = await calendarRequest<{ id: string; url: string }>("ics-feeds", "POST", {
			...feed,
			includePending: false,
		});
		setCreating(false);
		if (response.ok) {
			setIssued({ feedId: response.data.id, url: response.data.url });
		} else {
			toast.error(
				response.code === "feeds_disabled"
					? t(
							"settings.calendarConnections.feeds.disabled",
							"Your organization has turned these feeds off.",
						)
					: t("settings.calendarConnections.feeds.createFailed", "The feed could not be created."),
			);
		}
		// Also after a failure: someone else may have created or turned off the feed meanwhile.
		router.refresh();
		return response.ok;
	};

	return { creating, issued, setIssued, create };
}

/** The employee's own ICS feed. */
export function PersonalFeedCard({
	personalFeed,
}: {
	personalFeed: OwnCalendarConnectionsData["personalFeed"];
}) {
	const { t } = useTranslate();
	const { creating, issued, setIssued, create } = useCreateFeed();
	const { enabled, feed } = personalFeed;
	if (!enabled && !feed) return null;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>
					{t("settings.calendarConnections.personalFeed.title", "Personal calendar feed")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.calendarConnections.personalFeed.description",
						"A private address for calendar apps that can subscribe, such as Apple Calendar. It shows your absences with their type and note.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{feed ? (
					<FeedDetails
						feed={feed}
						enabled={enabled}
						name={t("settings.calendarConnections.personalFeed.name", "Your feed")}
						issued={issued}
						onIssued={setIssued}
					/>
				) : (
					<Button
						type="button"
						disabled={creating}
						onClick={() => void create({ feedType: "user" })}
					>
						{creating ? <IconLoader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
						{t("settings.calendarConnections.personalFeed.create", "Create feed")}
					</Button>
				)}
			</CardContent>
		</Card>
	);
}

/** ICS feeds of the teams the viewer manages; nothing for anyone else. */
export function TeamFeedsCard({
	teamFeeds,
}: {
	teamFeeds: OwnCalendarConnectionsData["teamFeeds"];
}) {
	const { t } = useTranslate();
	const { creating, issued, setIssued, create } = useCreateFeed();
	const teamSelectId = useId();
	const [teamId, setTeamId] = useState("");
	const { enabled, feeds, teamsWithoutFeed } = teamFeeds;
	const canCreate = enabled && teamsWithoutFeed.length > 0;
	if (!canCreate && feeds.length === 0) return null;
	const selected = teamsWithoutFeed.find((team) => team.id === teamId);

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>{t("settings.calendarConnections.teamFeeds.title", "Team feeds")}</CardTitle>
				<CardDescription>
					{t(
						"settings.calendarConnections.teamFeeds.description",
						"Show when the people of a team you manage are absent. A team feed names the person, but never the type of absence or a note.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-6">
				{feeds.length > 0 ? (
					<ul className="divide-y rounded-lg border">
						{feeds.map((feed) => (
							<li key={feed.id} className="space-y-3 p-4">
								<p className="break-words font-medium">{feed.teamName}</p>
								<FeedDetails
									feed={feed}
									enabled={enabled}
									name={feed.teamName}
									issued={issued}
									onIssued={setIssued}
								/>
							</li>
						))}
					</ul>
				) : null}
				{canCreate ? (
					<div className="flex flex-wrap items-end gap-3">
						<div className="flex min-w-0 max-w-sm grow flex-col gap-2">
							<Label htmlFor={teamSelectId}>
								{t("settings.calendarConnections.teamFeeds.team", "Team")}
							</Label>
							<Select
								value={selected ? teamId : ""}
								onValueChange={(value) => setTeamId(value ?? "")}
							>
								<SelectTrigger id={teamSelectId} className="w-full">
									<SelectValue
										placeholder={t(
											"settings.calendarConnections.teamFeeds.choose",
											"Choose a team",
										)}
									>
										{selected?.name}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{teamsWithoutFeed.map((team) => (
										<SelectItem key={team.id} value={team.id}>
											{team.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<Button
							type="button"
							disabled={!selected || creating}
							onClick={() => selected && void create({ feedType: "team", teamId: selected.id })}
						>
							{creating ? <IconLoader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
							{t("settings.calendarConnections.teamFeeds.create", "Create team feed")}
						</Button>
					</div>
				) : null}
			</CardContent>
		</Card>
	);
}

function FeedDetails({
	feed,
	enabled,
	name,
	issued,
	onIssued,
}: {
	feed: CalendarFeed;
	/** False when the organization turned this kind of feed off; it can then only be deleted. */
	enabled: boolean;
	/** Tells the buttons of several feeds apart. */
	name: string;
	issued: IssuedAddress | null;
	onIssued: (address: IssuedAddress | null) => void;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const display = useDisplayContext();
	const switchId = useId();
	const [includePending, setIncludePending] = useState(feed.includePending);
	const [pending, setPending] = useState(false);

	const changePending = async (next: boolean) => {
		setIncludePending(next);
		setPending(true);
		const response = await calendarRequest(`ics-feeds/${feed.id}`, "PATCH", {
			includePending: next,
		});
		setPending(false);
		if (response.ok) {
			router.refresh();
			return;
		}
		setIncludePending(!next);
		toast.error(
			t("settings.calendarConnections.feeds.changeFailed", "The change could not be saved."),
		);
	};

	const renew = async () => {
		const response = await calendarRequest<{ url: string }>(
			`ics-feeds/${feed.id}/regenerate`,
			"POST",
		);
		if (response.ok) {
			onIssued({ feedId: feed.id, url: response.data.url });
		} else {
			toast.error(
				t("settings.calendarConnections.feeds.renewFailed", "The address could not be renewed."),
			);
		}
		router.refresh();
	};

	const remove = async () => {
		const response = await calendarRequest(`ics-feeds/${feed.id}`, "DELETE");
		if (response.ok) {
			onIssued(null);
			toast.success(t("settings.calendarConnections.feeds.deleted", "Feed deleted"));
		} else {
			toast.error(
				t("settings.calendarConnections.feeds.deleteFailed", "The feed could not be deleted."),
			);
		}
		router.refresh();
	};

	return (
		<div className="space-y-4">
			{!enabled ? (
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.calendarConnections.feeds.turnedOff",
						"Your organization has turned these feeds off. Calendar apps no longer get updates.",
					)}
				</p>
			) : null}
			{issued?.feedId === feed.id ? (
				<FeedAddress key={issued.url} url={issued.url} onDone={() => onIssued(null)} />
			) : null}
			<p className="text-sm text-muted-foreground">
				{feed.lastUsedAt
					? t(
							"settings.calendarConnections.feeds.lastUsed",
							"Last fetched by a calendar app {time}",
							{
								time: formatInstant(parseInstant(feed.lastUsedAt), display, "dateTimeMedium"),
							},
						)
					: t("settings.calendarConnections.feeds.neverUsed", "Not used by a calendar app yet")}
			</p>
			<div className="flex items-center justify-between gap-4">
				<Label htmlFor={switchId} className="leading-snug">
					{t(
						"settings.calendarConnections.feeds.includePending",
						"Also show requests that are not approved yet",
					)}
				</Label>
				<Switch
					id={switchId}
					checked={includePending}
					disabled={pending || !enabled}
					onCheckedChange={(next) => void changePending(next)}
				/>
			</div>
			<div className="flex flex-wrap gap-2">
				{enabled ? (
					<ConfirmButton
						label={t("settings.calendarConnections.feeds.renew", "Renew address")}
						accessibleLabel={t(
							"settings.calendarConnections.feeds.renewNamed",
							"Renew address: {name}",
							{ name },
						)}
						title={t("settings.calendarConnections.feeds.renewTitle", "Renew the address?")}
						description={t(
							"settings.calendarConnections.feeds.renewDescription",
							"The current address stops working at once. Subscribe again with the new one.",
						)}
						onConfirm={renew}
					/>
				) : null}
				<ConfirmButton
					label={t("settings.calendarConnections.feeds.delete", "Delete feed")}
					accessibleLabel={t(
						"settings.calendarConnections.feeds.deleteNamed",
						"Delete feed: {name}",
						{ name },
					)}
					title={t("settings.calendarConnections.feeds.deleteTitle", "Delete this feed?")}
					description={t(
						"settings.calendarConnections.feeds.deleteDescription",
						"Its address stops working at once, for everyone who subscribed to it.",
					)}
					onConfirm={remove}
				/>
			</div>
		</div>
	);
}

function FeedAddress({ url, onDone }: { url: string; onDone: () => void }) {
	const { t } = useTranslate();
	const inputId = useId();
	const [copied, setCopied] = useState(false);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(url);
			setCopied(true);
		} catch {
			toast.error(
				t(
					"settings.calendarConnections.feeds.copyFailed",
					"The address could not be copied. Select it and copy it yourself.",
				),
			);
		}
	};

	return (
		<div className="space-y-3 rounded-md border bg-muted/50 p-3" role="status">
			<p className="text-sm">
				{t(
					"settings.calendarConnections.feeds.shownOnce",
					"Copy this address into your calendar app now. It is shown only once. Anyone who has it can see the feed, so do not pass it on.",
				)}
			</p>
			<div className="space-y-2">
				<Label htmlFor={inputId}>
					{t("settings.calendarConnections.feeds.address", "Feed address")}
				</Label>
				<div className="flex gap-2">
					<Input
						id={inputId}
						readOnly
						value={url}
						className="min-w-0 bg-background font-mono text-sm"
						onFocus={(event) => event.currentTarget.select()}
					/>
					<Button type="button" variant="outline" onClick={() => void copy()}>
						{copied ? (
							<IconCheck className="size-4" aria-hidden="true" />
						) : (
							<IconCopy className="size-4" aria-hidden="true" />
						)}
						{copied
							? t("settings.calendarConnections.feeds.copied", "Copied")
							: t("settings.calendarConnections.feeds.copy", "Copy")}
					</Button>
				</div>
			</div>
			<Button type="button" variant="outline" size="sm" onClick={onDone}>
				{t("settings.calendarConnections.feeds.done", "Done")}
			</Button>
		</div>
	);
}
