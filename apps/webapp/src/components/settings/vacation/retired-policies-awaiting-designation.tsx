"use client";

import { IconArchive } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { listRetiredPoliciesAwaitingDesignation } from "@/app/[locale]/(app)/settings/vacation/expiry-classification-actions";
import { SettingsLoadError } from "@/components/settings/settings-load-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { RetiredPolicyAwaitingDesignation } from "@/lib/absences/earning-year-leave-store";
import { queryKeys } from "@/lib/query/keys";
import { VacationPolicyExpiryClassificationPanel } from "./vacation-policy-expiry-classification";

/**
 * Deactivated vacation policies whose carried leave is still unclassified (#2080): the policies
 * table lists only active policies, so HR designates these here. Hidden when there are none.
 */
export function RetiredPoliciesAwaitingDesignation({ organizationId }: { organizationId: string }) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [designating, setDesignating] = useState<RetiredPolicyAwaitingDesignation | null>(null);
	const queryKey = queryKeys.vacationPolicies.retiredAwaitingDesignation(organizationId);
	const { data, isError, isFetching, refetch } = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await listRetiredPoliciesAwaitingDesignation();
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
	});

	if (isError)
		return (
			<div className="max-w-xl">
				<SettingsLoadError
					message={t(
						"settings.vacation.retiredPolicies.loadFailed",
						"Deactivated policies awaiting a leave-expiry designation could not be loaded.",
					)}
					onRetry={() => void refetch()}
					isRetrying={isFetching}
				/>
			</div>
		);
	if (!data?.length) return null;

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconArchive aria-hidden="true" className="size-5" />
					{t(
						"settings.vacation.retiredPolicies.title",
						"Deactivated policies awaiting designation",
					)}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.vacation.retiredPolicies.description",
						"Leave earned under these deactivated policies stays outstanding until you designate whether German leave-expiry rules apply to it.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<ul className="divide-y">
					{data.map((policy) => (
						<li
							key={policy.id}
							className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
						>
							<div className="min-w-0">
								<p className="font-medium">{policy.name}</p>
								<p className="text-sm text-muted-foreground">
									{t(
										"settings.vacation.retiredPolicies.earningYears",
										"Carried leave earned in {years}",
										{ years: policy.earningYears.join(", ") },
									)}
								</p>
							</div>
							<Button type="button" variant="outline" onClick={() => setDesignating(policy)}>
								{t("settings.vacation.retiredPolicies.designate", "Designate")}
							</Button>
						</li>
					))}
				</ul>
			</CardContent>
			{designating ? (
				<VacationPolicyExpiryClassificationPanel
					open
					onOpenChange={(open) => {
						if (!open) setDesignating(null);
					}}
					policy={designating}
					onClassified={() => queryClient.invalidateQueries({ queryKey })}
				/>
			) : null}
		</Card>
	);
}
