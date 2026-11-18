"use client";

import { useTranslate } from "@tolgee/react";
import { SettingsCard } from "@/components/settings/settings-card";
import type {
	FeatureFlag,
	SettingsEntry,
	SettingsGroupConfig,
} from "@/components/settings/settings-config";
import { useOrganizationSettings } from "@/stores/organization-settings-store";
import { SettingsSearch, useSettingsSearch } from "./settings-search";

interface SettingsGridProps {
	visibleSettings: SettingsEntry[];
	visibleGroups: SettingsGroupConfig[];
}

export function SettingsGrid({ visibleSettings, visibleGroups }: SettingsGridProps) {
	const { t } = useTranslate();
	const orgSettings = useOrganizationSettings();
	const isHydrated = orgSettings.isHydrated;
	const { query, setQuery, matchingGroups } = useSettingsSearch(visibleSettings, visibleGroups);

	const isFeatureEnabled = (feature: FeatureFlag | undefined): boolean => {
		if (!feature) return true;
		return orgSettings[feature] ?? false;
	};
	if (visibleSettings.length === 0) {
		return (
			<p role="status" className="rounded-lg border p-6 text-sm text-muted-foreground">
				{t(
					"settings.directory.empty",
					"No settings are available for this account and organization.",
				)}
			</p>
		);
	}

	return (
		<div className="space-y-8">
			<div className="space-y-2 text-sm font-medium">
				<p>{t("settings.search.label", "Search settings")}</p>
				<SettingsSearch value={query} onChange={setQuery} />
			</div>
			{matchingGroups.length === 0 ? (
				<p role="status" className="py-8 text-center text-sm text-muted-foreground">
					{t("settings.search.noResults", "No settings found. Try a different search.")}
				</p>
			) : null}
			{matchingGroups.map((group) => {
				return (
					<section key={group.id} aria-labelledby={`settings-group-${group.id}`}>
						<h2
							id={`settings-group-${group.id}`}
							className="sticky top-0 z-10 -mx-1 mb-3 bg-background px-1 py-2 text-base font-semibold"
						>
							{t(group.labelKey, group.labelDefault)}
						</h2>
						<div className="grid gap-4 md:grid-cols-2">
							{group.entries.map((entry) => {
								const hasFeatureFlag = !!entry.requiredFeature;
								const isLoading = hasFeatureFlag && !isHydrated;
								const isDisabled =
									hasFeatureFlag && isHydrated && !isFeatureEnabled(entry.requiredFeature);

								return (
									<SettingsCard
										key={entry.id}
										title={t(entry.titleKey, entry.titleDefault)}
										description={t(entry.descriptionKey, entry.descriptionDefault)}
										href={entry.href}
										icon={entry.icon}
										disabled={isDisabled}
										loading={isLoading}
									/>
								);
							})}
						</div>
					</section>
				);
			})}
		</div>
	);
}
