"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { updateOrganizationTimezone } from "@/app/[locale]/(app)/settings/organization/actions";
import { TimezonePicker } from "@/components/settings/timezone-picker";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { useServerDataState } from "@/hooks/use-server-data-state";
import {
	meetsSettingsAccess,
	type SettingsAccess,
} from "@/lib/organization-action/settings-access-level";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useRouter } from "@/navigation";
import { useOrganizationSettings } from "@/stores/organization-settings-store";

interface OrganizationTimezoneCardProps {
	timezone: string;
	/** The viewer's settings access, worked out on the server (ADR 0002). */
	settingsAccess: SettingsAccess | null;
}

export function OrganizationTimezoneCard({
	timezone: initialTimezone,
	settingsAccess,
}: OrganizationTimezoneCardProps) {
	const { t } = useTranslate();
	const router = useRouter();
	const [isPending, startTransition] = useTransition();
	const [isSaving, setIsSaving] = useState(false);
	const [timezone, setTimezone] = useServerDataState(initialTimezone);
	const setOrgSettings = useOrganizationSettings((state) => state.setSettings);

	const canEdit = meetsSettingsAccess(settingsAccess, "owner");

	const handleTimezoneChange = async (newTimezone: string) => {
		if (!canEdit || isSaving) return;

		const previousTimezone = timezone;

		// Optimistic update
		setTimezone(newTimezone);
		setOrgSettings({ timezone: newTimezone });

		// Lock the picker until the save settles so a second pick cannot race the first.
		setIsSaving(true);
		const result = await runWithCleanup(
			() => updateOrganizationTimezone(newTimezone),
			() => setIsSaving(false),
		);

		if (result.success) {
			// The save is committed; balances follow once they are rebuilt.
			toast.success(
				t("organization.timezone.updated", "Organization timezone updated to {timezone}", {
					timezone: newTimezone,
				}),
				{
					description: t(
						"organization.timezone.balances-recalculating",
						"Work balances are being recalculated for the new timezone and stay hidden until they are ready.",
					),
				},
			);
			startTransition(() => {
				router.refresh();
			});
		} else {
			// Revert optimistic update
			setTimezone(previousTimezone);
			setOrgSettings({ timezone: previousTimezone });
			toast.error(
				result.error ||
					t("organization.timezone.update-failed", "Failed to update organization timezone"),
			);
		}
	};

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>
					<h2>{t("organization.timezone.title", "Timezone")}</h2>
				</CardTitle>
				<CardDescription>
					{t(
						"organization.timezone.description",
						"Set the default timezone for your organization. This is used for absence tracking, reports, and other date-based features. Individual users can override this in their profile settings.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="flex max-w-md flex-col gap-2">
					<div className="flex items-center justify-between">
						<Label htmlFor="timezone-picker">
							{t("organization.timezone.default", "Default Timezone")}
						</Label>
						{(isPending || isSaving) && (
							<IconLoader2
								aria-hidden="true"
								className="size-4 animate-spin text-muted-foreground"
							/>
						)}
					</div>
					<TimezonePicker
						id="timezone-picker"
						value={timezone}
						onChange={handleTimezoneChange}
						disabled={!canEdit || isPending || isSaving}
					/>
				</div>

				{!canEdit && (
					<p className="text-xs text-muted-foreground">
						{t(
							"organization.timezone.owner-only",
							"Only organization owners can change the timezone setting.",
						)}
					</p>
				)}
			</CardContent>
		</Card>
	);
}
