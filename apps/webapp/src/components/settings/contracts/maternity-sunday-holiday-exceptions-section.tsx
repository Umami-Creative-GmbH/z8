"use client";

import {
	IconCalendarOff,
	IconExternalLink,
	IconInfoCircle,
	IconLoader2,
	IconShieldCheck,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import { acknowledgeSundayHolidayExceptionAction } from "@/app/[locale]/(app)/settings/contracts/maternity-sunday-holiday-exception-actions";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query/keys";
import type { SundayHolidayExceptionConditions } from "@/lib/statutory/maternity/sunday-holiday-exception-review";
import {
	type ArbzgSundayGround,
	arbzgSundayGrounds,
} from "@/lib/statutory/maternity/protection-record-kinds";
import { reviewItemsWith, type StatutoryReviewItemWith } from "@/lib/statutory/review-items";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { sundayHolidayExceptionRefusals } from "./maternity-sunday-holiday-exception-refusals";
import { useStatutoryReviewDomain } from "./statutory-review-inbox-query";
import { invalidatedItemClassName } from "./statutory-review-labels";
import { invalidateStatutoryReviewViews } from "./statutory-review-query-keys";
import { InvalidatedAcknowledgementNotice } from "./statutory-review-shared";

type ExceptionItem = StatutoryReviewItemWith<"maternity_sunday_holiday_exception">;

/**
 * Work on Sundays and public holidays of employees in a limits period (#2120). An org admin confirms the
 * conditions of § 6 Abs. 1 MuSchG for it; the acknowledgement covers the work as shown and lifts its
 * publication block while its week has a work-free substitute day. No free text: it could hold a
 * health fact.
 */
export function MaternitySundayHolidayExceptionsSection({
	organizationId,
	organizationTimezone,
	includeResolved = false,
	showWhenEmpty = false,
}: {
	organizationId: string;
	/** The work and its acknowledgements are shown in it, never in the viewer's. */
	organizationTimezone: string;
	/** Also list findings a current exception covers. */
	includeResolved?: boolean;
	/** Show the card with an empty note instead of nothing (the domain filter is selected). */
	showWhenEmpty?: boolean;
}) {
	const { t } = useTranslate();
	const query = useStatutoryReviewDomain({
		organizationId,
		domain: "maternity_protection",
		includeResolved,
	});
	const items = reviewItemsWith(query.data ?? [], "maternity_sunday_holiday_exception");
	if (query.isLoading || (items.length === 0 && !query.isError && !showWhenEmpty)) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconCalendarOff className="size-5" aria-hidden="true" />
					{t(
						"settings.contracts.reviews.maternitySundayHoliday.title",
						"Maternity protection: Sunday and public-holiday work",
					)}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.reviews.maternitySundayHoliday.description",
						"Work on Sundays and public holidays is allowed only under § 6 Abs. 1 MuSchG. Confirm its conditions; the exception covers the work as shown here, and not while the week has no work-free substitute day: a day from Monday to Saturday without work, no public holiday, after at least 11 hours of rest.",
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
							"settings.contracts.reviews.maternitySundayHoliday.empty",
							"No Sunday or public-holiday work needs an exception.",
						)}
					</div>
				) : (
					<ul className="divide-y rounded-md border">
						{items.map((item) => (
							<SundayHolidayExceptionListItem
								key={item.id}
								organizationId={organizationId}
								timezone={organizationTimezone}
								item={item}
							/>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

function SundayHolidayExceptionListItem({
	organizationId,
	timezone,
	item,
}: {
	organizationId: string;
	timezone: string;
	item: ExceptionItem;
}) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const timeFormat = useTimeFormat();
	const [open, setOpen] = useState(false);
	const { detail } = item;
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
					{t("settings.contracts.reviews.maternitySundayHoliday.hours", "{from} to {until}", {
						from: formatInstant(instantFromDate(detail.from), context, "time"),
						until: formatInstant(instantFromDate(detail.until), context, "time"),
					})}
				</span>
				{item.acknowledgementStatus === "current" ? (
					<Badge variant="secondary">
						{t(
							"settings.contracts.reviews.maternitySundayHoliday.covered",
							"Exception acknowledged",
						)}
					</Badge>
				) : null}
				<span className="text-muted-foreground text-xs">{item.legalReference}</span>
			</div>
			{item.acknowledgementStatus === "no_longer_applies" ? (
				<InvalidatedAcknowledgementNotice status="no_longer_applies">
					{t(
						"settings.contracts.reviews.maternitySundayHoliday.noLongerApplies",
						"Acknowledgement no longer applies: the week of this work has no work-free substitute day, so no exception covers it. Free a day from Monday to Saturday of that week.",
					)}
				</InvalidatedAcknowledgementNotice>
			) : detail.withoutSubstituteDay ? (
				<InvalidatedAcknowledgementNotice>
					{t(
						"settings.contracts.reviews.maternitySundayHoliday.withoutSubstituteDay",
						"The week of this work has no work-free substitute day, so no exception covers it. Free a day from Monday to Saturday of that week.",
					)}
				</InvalidatedAcknowledgementNotice>
			) : item.acknowledgementStatus === "stale" ? (
				<InvalidatedAcknowledgementNotice />
			) : null}
			{detail.acknowledgements.length > 0 ? (
				<ul className="space-y-1 text-muted-foreground text-xs">
					{detail.acknowledgements.map((record) => (
						<li key={record.id} className="tabular-nums">
							{t(
								"settings.contracts.reviews.maternitySundayHoliday.acknowledgement",
								"Conditions confirmed by {name}, {at}; {ground}",
								{
									name: record.acknowledgedByName,
									at: formatInstant(
										instantFromDate(record.acknowledgedAt),
										context,
										"dateTimeMedium",
									),
									ground: record.arbzgGround ? groundLabel(record.arbzgGround, t) : "",
								},
							)}
						</li>
					))}
				</ul>
			) : null}
			{!item.acknowledgeable || item.acknowledgementStatus === "current" ? null : open ? (
				<SundayHolidayExceptionForm
					organizationId={organizationId}
					item={item}
					onClose={() => setOpen(false)}
				/>
			) : (
				<div>
					<Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
						<IconShieldCheck className="mr-1.5 size-4" aria-hidden="true" />
						{t(
							"settings.contracts.reviews.maternitySundayHoliday.acknowledge",
							"Acknowledge exception…",
						)}
					</Button>
				</div>
			)}
		</li>
	);
}

const conditionNames = ["willingness", "loneWorkRiskRuledOut"] as const;

function conditionLabel(
	condition: (typeof conditionNames)[number],
	t: ReturnType<typeof useTranslate>["t"],
): string {
	switch (condition) {
		case "willingness":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.willingness",
				"The employee expressly declared her willingness to do this work.",
			);
		case "loneWorkRiskRuledOut":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.loneWork",
				"The risk assessment rules out unacceptable danger from working alone.",
			);
	}
}

function groundLabel(ground: ArbzgSundayGround, t: ReturnType<typeof useTranslate>["t"]): string {
	switch (ground) {
		case "abs_1_nr_1":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_1",
				"§ 10 Abs. 1 Nr. 1 ArbZG: emergency and rescue services, fire brigades",
			);
		case "abs_1_nr_2":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_2",
				"§ 10 Abs. 1 Nr. 2 ArbZG: public safety and order, courts, authorities, defence",
			);
		case "abs_1_nr_3":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_3",
				"§ 10 Abs. 1 Nr. 3 ArbZG: hospitals and other care, nursing and treatment",
			);
		case "abs_1_nr_4":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_4",
				"§ 10 Abs. 1 Nr. 4 ArbZG: restaurants, accommodation, households",
			);
		case "abs_1_nr_5":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_5",
				"§ 10 Abs. 1 Nr. 5 ArbZG: music, theatre, film and similar performances",
			);
		case "abs_1_nr_6":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_6",
				"§ 10 Abs. 1 Nr. 6 ArbZG: non-commercial events of churches, associations, parties",
			);
		case "abs_1_nr_7":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_7",
				"§ 10 Abs. 1 Nr. 7 ArbZG: sport, leisure, tourism, museums, libraries",
			);
		case "abs_1_nr_8":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_8",
				"§ 10 Abs. 1 Nr. 8 ArbZG: broadcasting, press, news agencies",
			);
		case "abs_1_nr_9":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_9",
				"§ 10 Abs. 1 Nr. 9 ArbZG: trade fairs, exhibitions, markets, festivals",
			);
		case "abs_1_nr_10":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_10",
				"§ 10 Abs. 1 Nr. 10 ArbZG: transport, perishable goods",
			);
		case "abs_1_nr_11":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_11",
				"§ 10 Abs. 1 Nr. 11 ArbZG: energy and water supply, waste disposal",
			);
		case "abs_1_nr_12":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_12",
				"§ 10 Abs. 1 Nr. 12 ArbZG: agriculture and animal care",
			);
		case "abs_1_nr_13":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_13",
				"§ 10 Abs. 1 Nr. 13 ArbZG: security services, guarding of premises",
			);
		case "abs_1_nr_14":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_14",
				"§ 10 Abs. 1 Nr. 14 ArbZG: cleaning and maintenance, preparing the resumption of work, data networks",
			);
		case "abs_1_nr_15":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_15",
				"§ 10 Abs. 1 Nr. 15 ArbZG: preventing spoilage or failed results, continuous research",
			);
		case "abs_1_nr_16":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_1_nr_16",
				"§ 10 Abs. 1 Nr. 16 ArbZG: preventing destruction or serious damage of production facilities",
			);
		case "abs_2":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_2",
				"§ 10 Abs. 2 ArbZG: production work that needs fewer people than an interruption",
			);
		case "abs_3":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_3",
				"§ 10 Abs. 3 ArbZG: bakeries, up to three hours",
			);
		case "abs_4":
			return t(
				"settings.contracts.reviews.maternitySundayHoliday.ground.abs_4",
				"§ 10 Abs. 4 ArbZG: large-value payments, money, currency and securities trading on certain holidays",
			);
	}
}

/** What is entered: the ground is chosen, never assumed. */
type ConditionsInput = Omit<SundayHolidayExceptionConditions, "arbzgGround"> & {
	readonly arbzgGround: ArbzgSundayGround | "";
};

function SundayHolidayExceptionForm({
	organizationId,
	item,
	onClose,
}: {
	organizationId: string;
	item: ExceptionItem;
	onClose: () => void;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (conditions: SundayHolidayExceptionConditions) => {
			const result = await acknowledgeSundayHolidayExceptionAction({
				employeeId: item.employeeId,
				subjectKey: item.subjectKey,
				periodStart: item.periodStart,
				expectedFingerprint: item.inputFingerprint,
				...conditions,
			});
			if (!result.success) {
				throw new Error(actionErrorMessage(t, result, sundayHolidayExceptionRefusals));
			}
		},
		onSuccess: () => {
			toast.success(
				t(
					"settings.contracts.reviews.maternitySundayHoliday.acknowledged",
					"Exception acknowledged",
				),
			);
			onClose();
		},
		onError: (error) => toast.error(error.message),
		// Also after a refusal (changed, or no substitute day): the list then shows what changed.
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: queryKeys.compliance.all }),
				invalidateStatutoryReviewViews(queryClient, organizationId, "maternity_protection"),
			]),
	});
	const form = useForm({
		defaultValues: {
			willingness: false,
			loneWorkRiskRuledOut: false,
			arbzgGround: "",
		} as ConditionsInput,
		onSubmit: async ({ value }) => {
			const { arbzgGround } = value;
			if (!arbzgGround) return;
			// A refusal is shown by onError; the form keeps what was entered.
			await mutation.mutateAsync({ ...value, arbzgGround }).catch(() => undefined);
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
										"settings.contracts.reviews.maternitySundayHoliday.conditionRequired",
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
				name="arbzgGround"
				validators={{
					onSubmit: ({ value }) =>
						value
							? undefined
							: t(
									"settings.contracts.reviews.maternitySundayHoliday.groundRequired",
									"Choose the exception of § 10 ArbZG that allows the work.",
								),
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field)}>
							{t(
								"settings.contracts.reviews.maternitySundayHoliday.groundLabel",
								"Sunday and holiday work is allowed by",
							)}
						</TFormLabel>
						<Select
							name={field.name}
							value={field.state.value || null}
							onValueChange={(value) => field.handleChange((value ?? "") as ArbzgSundayGround | "")}
						>
							<TFormControl hasError={fieldHasError(field)}>
								<SelectTrigger className="w-full max-w-xl" onBlur={field.handleBlur}>
									<SelectValue
										placeholder={t(
											"settings.contracts.reviews.maternitySundayHoliday.groundPlaceholder",
											"Choose a ground of § 10 ArbZG",
										)}
									/>
								</SelectTrigger>
							</TFormControl>
							<SelectContent>
								{arbzgSundayGrounds.map((ground) => (
									<SelectItem key={ground} value={ground}>
										{groundLabel(ground, t)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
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
					{t("settings.contracts.reviews.maternitySundayHoliday.confirm", "Acknowledge exception")}
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={onClose}>
					{t("common.cancel", "Cancel")}
				</Button>
			</div>
		</form>
	);
}
