"use client";

import {
	IconExternalLink,
	IconInfoCircle,
	IconLoader2,
	IconMoonStars,
	IconShieldCheck,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	acknowledgeEveningExceptionAction,
	listEveningExceptionsAction,
} from "@/app/[locale]/(app)/settings/contracts/maternity-evening-exception-actions";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query/keys";
import type {
	EveningExceptionConditions,
	EveningExceptionItem,
} from "@/lib/statutory/maternity/evening-exception-review";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { eveningExceptionRefusals } from "./maternity-evening-exception-refusals";
import { invalidatedItemClassName } from "./statutory-review-labels";
import {
	eveningExceptionsQueryKey,
	invalidateStatutoryReviewViews,
} from "./statutory-review-query-keys";
import { InvalidatedAcknowledgementNotice } from "./statutory-review-shared";

/**
 * Work from 20:00 to 22:00 of employees in a limits period (#2119). An org admin confirms the conditions
 * of § 28 MuSchG for it; the acknowledgement covers the work as shown and lifts its publication block. No
 * free text: it could hold a health fact.
 */
export function MaternityEveningExceptionsSection({
	organizationId,
	includeResolved = false,
	showWhenEmpty = false,
}: {
	organizationId: string;
	/** Also list findings a current exception covers. */
	includeResolved?: boolean;
	/** Show the card with an empty note instead of nothing (the domain filter is selected). */
	showWhenEmpty?: boolean;
}) {
	const { t } = useTranslate();
	const query = useQuery({
		queryKey: [...eveningExceptionsQueryKey(organizationId), includeResolved],
		queryFn: async () => {
			const result = await listEveningExceptionsAction({ includeAcknowledged: includeResolved });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
	});
	const items = query.data?.items ?? [];
	if (query.isLoading || (items.length === 0 && !query.isError && !showWhenEmpty)) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconMoonStars className="size-5" aria-hidden="true" />
					{t(
						"settings.contracts.reviews.maternityEvening.title",
						"Maternity protection: evening work",
					)}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.reviews.maternityEvening.description",
						"Work from 20:00 to 22:00 is allowed only under the exception of § 28 MuSchG. Confirm its conditions; the exception covers the work as shown here, never work after 22:00, and ends with a recorded refusal or provisional prohibition.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{query.isError ? (
					<p className="text-destructive text-sm" role="alert">
						{query.error.message}
					</p>
				) : items.length === 0 ? (
					<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
						<IconInfoCircle className="size-4" aria-hidden="true" />
						{t(
							"settings.contracts.reviews.maternityEvening.empty",
							"No evening work needs an exception.",
						)}
					</div>
				) : (
					<ul className="divide-y rounded-md border">
						{items.map((item) => (
							<EveningExceptionListItem
								key={item.findingId}
								organizationId={organizationId}
								timezone={query.data?.timezone ?? "UTC"}
								today={query.data?.today ?? item.periodStart}
								item={item}
							/>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

function EveningExceptionListItem({
	organizationId,
	timezone,
	today,
	item,
}: {
	organizationId: string;
	timezone: string;
	today: string;
	item: EveningExceptionItem;
}) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const timeFormat = useTimeFormat();
	const [open, setOpen] = useState(false);
	const context = { locale, timezone, timeFormat };
	const day = (value: string) => formatPlainDate(parsePlainDate(value), locale, "dateMedium");
	return (
		<li
			className={cn(
				"flex flex-col gap-3 p-3",
				invalidatedItemClassName(item.acknowledgementStatus),
			)}
		>
			<div className="flex flex-wrap items-center gap-2">
				<Link
					href={`/settings/employees/${item.employeeId}#contract`}
					className="inline-flex items-center gap-1 font-medium hover:underline"
				>
					{item.employeeName}
					<IconExternalLink className="size-3.5" aria-hidden="true" />
				</Link>
				<span className="text-muted-foreground text-sm tabular-nums">{day(item.periodStart)}</span>
				<span className="text-muted-foreground text-sm tabular-nums">
					{t("settings.contracts.reviews.maternityEvening.hours", "{from} to {until}", {
						from: formatInstant(instantFromDate(item.from), context, "time"),
						until: formatInstant(instantFromDate(item.until), context, "time"),
					})}
				</span>
				{item.acknowledgementStatus === "current" ? (
					<Badge variant="secondary">
						{t("settings.contracts.reviews.maternityEvening.covered", "Exception acknowledged")}
					</Badge>
				) : null}
				<span className="text-muted-foreground text-xs">{item.legalReference}</span>
			</div>
			{item.ended ? (
				<InvalidatedAcknowledgementNotice>
					{t(
						"settings.contracts.reviews.maternityEvening.ended",
						"A recorded refusal or provisional prohibition ended the acknowledged exception. Change the work, or acknowledge a later application.",
					)}
				</InvalidatedAcknowledgementNotice>
			) : item.acknowledgementStatus === "stale" ? (
				<InvalidatedAcknowledgementNotice />
			) : null}
			{item.acknowledgements.length > 0 ? (
				<ul className="space-y-1 text-muted-foreground text-xs">
					{item.acknowledgements.map((record) => (
						<li key={record.id} className="tabular-nums">
							{t(
								"settings.contracts.reviews.maternityEvening.acknowledgement",
								"Conditions confirmed by {name}, {at}; application received {received}",
								{
									name: record.acknowledgedByName,
									at: formatInstant(
										instantFromDate(record.acknowledgedAt),
										context,
										"dateTimeMedium",
									),
									received: record.applicationReceivedOn ? day(record.applicationReceivedOn) : "",
								},
							)}
						</li>
					))}
				</ul>
			) : null}
			{item.acknowledgementStatus === "current" ? null : open ? (
				<EveningExceptionForm
					organizationId={organizationId}
					latestDay={item.periodStart < today ? item.periodStart : today}
					item={item}
					onClose={() => setOpen(false)}
				/>
			) : (
				<div>
					<Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
						<IconShieldCheck className="mr-1.5 size-4" aria-hidden="true" />
						{t("settings.contracts.reviews.maternityEvening.acknowledge", "Acknowledge exception…")}
					</Button>
				</div>
			)}
		</li>
	);
}

const conditionNames = ["willingness", "medicalClearance", "loneWorkRiskRuledOut"] as const;

function conditionLabel(
	condition: (typeof conditionNames)[number],
	t: ReturnType<typeof useTranslate>["t"],
): string {
	switch (condition) {
		case "willingness":
			return t(
				"settings.contracts.reviews.maternityEvening.willingness",
				"The employee expressly declared her willingness to do this work.",
			);
		case "medicalClearance":
			return t(
				"settings.contracts.reviews.maternityEvening.medicalClearance",
				"A medical certificate states that nothing speaks against it.",
			);
		case "loneWorkRiskRuledOut":
			return t(
				"settings.contracts.reviews.maternityEvening.loneWork",
				"The risk assessment rules out unacceptable danger from working alone.",
			);
	}
}

function EveningExceptionForm({
	organizationId,
	latestDay,
	item,
	onClose,
}: {
	organizationId: string;
	latestDay: string;
	item: EveningExceptionItem;
	onClose: () => void;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (conditions: EveningExceptionConditions) => {
			const result = await acknowledgeEveningExceptionAction({
				employeeId: item.employeeId,
				subjectKey: item.subjectKey,
				periodStart: item.periodStart,
				expectedFingerprint: item.inputFingerprint,
				...conditions,
			});
			if (!result.success) {
				throw new Error(actionErrorMessage(t, result, eveningExceptionRefusals));
			}
		},
		onSuccess: () => {
			toast.success(
				t("settings.contracts.reviews.maternityEvening.acknowledged", "Exception acknowledged"),
			);
			onClose();
		},
		onError: (error) => toast.error(error.message),
		// Also after a refusal (changed or ended): the list then shows what changed.
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: eveningExceptionsQueryKey(organizationId) }),
				queryClient.invalidateQueries({ queryKey: queryKeys.compliance.all }),
				invalidateStatutoryReviewViews(queryClient, organizationId, "maternity_protection"),
			]),
	});
	const form = useForm({
		defaultValues: {
			willingness: false,
			medicalClearance: false,
			loneWorkRiskRuledOut: false,
			applicationReceivedOn: "",
		} as EveningExceptionConditions,
		onSubmit: async ({ value }) => {
			// A refusal is shown by onError; the form keeps what was entered.
			await mutation.mutateAsync(value).catch(() => undefined);
		},
	});
	return (
		<form
			className="space-y-3"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void form.handleSubmit();
			}}
		>
			{conditionNames.map((condition) => (
				<form.Field
					key={condition}
					name={condition}
					validators={{
						onSubmit: ({ value }) =>
							value
								? undefined
								: t(
										"settings.contracts.reviews.maternityEvening.conditionRequired",
										"This condition must be confirmed.",
									),
					}}
				>
					{(field) => (
						<TFormItem>
							<div className="flex items-start gap-2">
								<TFormControl hasError={fieldHasError(field)}>
									<Checkbox
										name={field.name}
										checked={field.state.value}
										onBlur={field.handleBlur}
										onCheckedChange={(checked) => field.handleChange(checked === true)}
									/>
								</TFormControl>
								<TFormLabel className="font-normal" hasError={fieldHasError(field)}>
									{conditionLabel(condition, t)}
								</TFormLabel>
							</div>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
			))}
			<form.Field
				name="applicationReceivedOn"
				validators={{
					onSubmit: ({ value }) =>
						value
							? undefined
							: t(
									"settings.contracts.reviews.maternityEvening.dateRequired",
									"Enter the day the authority received the complete application.",
								),
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field)}>
							{t(
								"settings.contracts.reviews.maternityEvening.applicationReceivedOn",
								"Complete application received by the authority on",
							)}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field)}>
							<Input
								type="date"
								className="w-48"
								max={latestDay}
								name={field.name}
								value={field.state.value}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</TFormControl>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
			<div className="flex gap-2">
				<Button type="submit" size="sm" disabled={mutation.isPending}>
					{mutation.isPending ? (
						<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
					) : (
						<IconShieldCheck className="mr-1.5 size-4" aria-hidden="true" />
					)}
					{t("settings.contracts.reviews.maternityEvening.confirm", "Acknowledge exception")}
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={onClose}>
					{t("common.cancel", "Cancel")}
				</Button>
			</div>
		</form>
	);
}
