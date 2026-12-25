"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useAppLocale } from "@/components/providers/app-locale-provider";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { systemClock } from "@/lib/datetime/temporal-core";
import { type DisplayContext, formatInstant } from "@/lib/datetime/temporal-format";
import type { ServerActionResult } from "@/lib/effect/result";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { TimezonePicker } from "./timezone-picker";

/** The wall-clock time now in `context.timezone`, or null when the zone cannot be formatted. */
function formatCurrentTime(context: DisplayContext): string | null {
	try {
		return formatInstant(systemClock.nowInstant(), context, "dateTimeMedium");
	} catch {
		return null;
	}
}

interface TimezoneSettingsProps {
	currentTimezone?: string;
	onUpdate: (timezone: string) => Promise<ServerActionResult<void>>;
}

export function TimezoneSettings({ currentTimezone = "UTC", onUpdate }: TimezoneSettingsProps) {
	const { t } = useTranslate();
	const [timezone, setTimezone] = useState(currentTimezone);
	const [isLoading, setIsLoading] = useState(false);
	const locale = useAppLocale();
	const timeFormat = useTimeFormat();
	const currentTime = useSyncExternalStore(
		() => () => undefined,
		() => formatCurrentTime({ locale, timezone, timeFormat }),
		() => null,
	);

	const handleSave = async () => {
		setIsLoading(true);
		const result = await onUpdate(timezone).then(
			(response) => response,
			() => null,
		);

		if (!result) {
			toast.error(t("settings.timezone.updateError", "An error occurred while updating timezone"));
			setIsLoading(false);
			return;
		}

		if (result.success) {
			toast.success(t("settings.timezone.updateSuccess", "Timezone updated successfully"));
		} else {
			toast.error(
				actionErrorMessage(t, result, {}, [
					"settings.timezone.updateFailed",
					"Failed to update timezone",
				]),
			);
		}

		setIsLoading(false);
	};

	const hasChanged = timezone !== currentTimezone;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>{t("settings.timezone.title", "Timezone")}</CardTitle>
				<CardDescription>
					{t(
						"settings.timezone.description",
						"Set your timezone for accurate date and time display across the application",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="max-w-md space-y-2">
					<Label htmlFor="profile-timezone" className="sr-only">
						{t("settings.timezone.title", "Timezone")}
					</Label>
					<TimezonePicker
						id="profile-timezone"
						value={timezone}
						onChange={setTimezone}
						disabled={isLoading}
					/>
					<p className="text-sm text-muted-foreground">
						{t("settings.timezone.currentTimePrefix", "Current time in {timezone}:", {
							timezone,
						})}
						{currentTime ? ` ${currentTime}` : null}
					</p>
				</div>

				{hasChanged && (
					<Button onClick={handleSave} disabled={isLoading} className="w-full @2xl/main:w-auto">
						{isLoading && <IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />}
						{t("settings.timezone.save", "Save Timezone")}
					</Button>
				)}
			</CardContent>
		</Card>
	);
}
