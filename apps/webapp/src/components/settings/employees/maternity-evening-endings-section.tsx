"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	listEveningEndingsAction,
	recordEveningEndingAction,
	withdrawEveningEndingAction,
} from "@/app/[locale]/(app)/settings/employees/maternity-protection-actions";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { formatInstant } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type {
	EveningEndingView,
	MaternityEveningEndingRefusal,
} from "@/lib/statutory/maternity/evening-exception-endings";
import {
	type MaternityEveningEndingKind,
	maternityEveningEndingKinds,
} from "@/lib/statutory/maternity/protection-record-kinds";

const refusals = {
	maternity_evening_no_limits_period: [
		"settings.maternityProtection.eveningEndings.refusal.noLimitsPeriod",
		"Record a working-time limits period first.",
	],
} as const satisfies RefusalMessages<MaternityEveningEndingRefusal>;

type Translate = ReturnType<typeof useTranslate>["t"];

function kindLabel(kind: MaternityEveningEndingKind, t: Translate): string {
	return kind === "refusal"
		? t("settings.maternityProtection.eveningEndings.refusalKind", "Application refused")
		: t("settings.maternityProtection.eveningEndings.prohibitionKind", "Provisionally prohibited");
}

function recordLabel(kind: MaternityEveningEndingKind, t: Translate): string {
	return kind === "refusal"
		? t("settings.maternityProtection.eveningEndings.recordRefusal", "Record refusal")
		: t(
				"settings.maternityProtection.eveningEndings.recordProhibition",
				"Record provisional prohibition",
			);
}

/**
 * The authority's decisions that end an employee's exception for evening work (#2119), for org admins.
 * One is withdrawn, never edited. Without a limits period existing ones stay listed and can be withdrawn;
 * with none of them either, nothing is shown.
 */
export function MaternityEveningEndingsSection({
	organizationId,
	employeeId,
	canRecord,
}: {
	readonly organizationId: string;
	readonly employeeId: string;
	/** Whether she has a limits period, which recording one requires. */
	readonly canRecord: boolean;
}) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const timeFormat = useTimeFormat();
	const queryKey = ["maternity-evening-endings", organizationId, employeeId];
	const query = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await listEveningEndingsAction({ employeeId });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
		staleTime: 30 * 1000,
	});
	if (!canRecord && !query.isError && !query.data?.endings.length) return null;
	return (
		<div className="space-y-2 rounded-md border p-3 text-sm">
			<p className="font-medium">
				{t("settings.maternityProtection.eveningEndings.title", "Decisions on evening work")}
			</p>
			<p className="text-muted-foreground text-xs">
				{t(
					"settings.maternityProtection.eveningEndings.description",
					"A refusal or provisional prohibition by the authority ends the acknowledged exceptions for work from 20:00 to 22:00 from now on. Published shifts stay published and are listed as conflicts. Withdraw a decision the authority lifted or that was recorded in error.",
				)}
			</p>
			{query.isPending ? (
				<IconLoader2 className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
			) : query.isError ? (
				<p className="text-destructive text-xs" role="alert">
					{query.error.message}
				</p>
			) : (
				<>
					{query.data.endings.length > 0 ? (
						<ul className="space-y-1">
							{query.data.endings.map((ending) => (
								<li key={ending.id} className="flex flex-wrap items-center gap-2 text-xs">
									<span>{kindLabel(ending.endingKind, t)}</span>
									<span className="text-muted-foreground tabular-nums">
										{formatInstant(
											instantFromDate(ending.recordedAt),
											{ locale, timezone: query.data.timezone, timeFormat },
											"dateTimeMedium",
										)}
									</span>
									{ending.withdrawnAt ? (
										<Badge variant="outline">
											{t("settings.maternityProtection.eveningEndings.withdrawn", "Withdrawn")}
										</Badge>
									) : (
										<ConfirmedWrite
											label={t("settings.maternityProtection.eveningEndings.withdraw", "Withdraw")}
											done={t(
												"settings.maternityProtection.eveningEndings.withdrawnToast",
												"Decision withdrawn",
											)}
											queryKey={queryKey}
											write={() => withdrawEveningEndingAction(endingOf(employeeId, ending))}
										/>
									)}
								</li>
							))}
						</ul>
					) : null}
					{canRecord ? (
						<div className="flex flex-wrap gap-2">
							{maternityEveningEndingKinds.map((endingKind) => (
								<ConfirmedWrite
									key={endingKind}
									label={recordLabel(endingKind, t)}
									done={t(
										"settings.maternityProtection.eveningEndings.recordedToast",
										"Decision recorded",
									)}
									queryKey={queryKey}
									write={() => recordEveningEndingAction({ employeeId, endingKind })}
								/>
							))}
						</div>
					) : null}
				</>
			)}
		</div>
	);
}

const endingOf = (employeeId: string, ending: EveningEndingView) => ({
	employeeId,
	endingId: ending.id,
});

/** A button that asks once before it writes. */
function ConfirmedWrite({
	label,
	done,
	queryKey,
	write,
}: {
	readonly label: string;
	/** Said once it is written. */
	readonly done: string;
	readonly queryKey: readonly string[];
	readonly write: () => ReturnType<
		typeof recordEveningEndingAction | typeof withdrawEveningEndingAction
	>;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [confirming, setConfirming] = useState(false);
	const mutation = useMutation({
		mutationFn: async () => {
			const result = await write();
			if (!result.success) throw new Error(actionErrorMessage(t, result, refusals));
		},
		onSuccess: () => {
			setConfirming(false);
			toast.success(done);
		},
		onError: (error) => toast.error(error.message),
		// Also after a refusal: another admin may have recorded something meanwhile.
		onSettled: () => queryClient.invalidateQueries({ queryKey }),
	});
	if (!confirming) {
		return (
			<Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>
				{label}
			</Button>
		);
	}
	return (
		<span className="flex gap-2">
			<Button
				type="button"
				size="sm"
				disabled={mutation.isPending}
				onClick={() => mutation.mutate()}
			>
				{mutation.isPending ? (
					<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
				) : null}
				{t("settings.maternityProtection.eveningEndings.confirm", "Confirm: {action}", {
					action: label,
				})}
			</Button>
			<Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
				{t("common.cancel", "Cancel")}
			</Button>
		</span>
	);
}
