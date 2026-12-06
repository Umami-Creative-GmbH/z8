"use client";

import { IconInfoCircle, IconLoader2, IconMoonStars, IconShieldCheck } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	acknowledgeYouthSectorExceptionAction,
	listYouthSectorExceptionsAction,
} from "@/app/[locale]/(app)/settings/contracts/youth-sector-exception-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { Textarea } from "@/components/ui/textarea";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query/keys";
import type {
	JarbschgSectorExceptionKind,
	OpenYouthSectorException,
} from "@/lib/statutory/youth/sector-exception-review";
import {
	type Section14Permission,
	section14Permissions,
} from "@/lib/statutory/youth/section-14-permissions";
import { cn } from "@/lib/utils";
import { section14PermissionLabel } from "./section-14-permission-labels";
import { statutoryFreeTextTooLong } from "./statutory-free-text-validation";
import { invalidatedItemClassName } from "./statutory-review-labels";
import {
	invalidateStatutoryReviewViews,
	youthReviewQueryKeys,
} from "./statutory-review-query-keys";
import {
	InvalidatedAcknowledgementNotice,
	StatutoryAcknowledgementHistory,
} from "./statutory-review-shared";
import { youthSectorExceptionRefusals } from "./youth-sector-exception-refusals";

type Translate = ReturnType<typeof useTranslate>["t"];

/** What is entered: night work's permission is chosen, never assumed. */
interface SectorExceptionInput {
	readonly reason: string;
	readonly legalNote: string;
	readonly section14Permission: Section14Permission | "";
}

const youthSectorExceptionsKey = youthReviewQueryKeys.sectorExceptions;

function kindLabel(kind: JarbschgSectorExceptionKind, t: Translate): string {
	switch (kind) {
		case "jarbschg_night_work":
			return t("settings.contracts.reviews.youth.kind.night", "Night work (20:00–06:00)");
		case "jarbschg_saturday_work":
			return t("settings.contracts.reviews.youth.kind.saturday", "Saturday work");
		case "jarbschg_sunday_work":
			return t("settings.contracts.reviews.youth.kind.sunday", "Sunday work");
		case "jarbschg_holiday_work":
			return t("settings.contracts.reviews.youth.kind.holiday", "Public holiday work");
		case "jarbschg_shift_span":
			return t(
				"settings.contracts.reviews.youth.kind.shiftSpan",
				"Shift span of 10 to 11 hours (§ 12)",
			);
	}
}

/** A finding's figure in minutes, worded by what the rule measures. */
function usedMinutesLabel(kind: JarbschgSectorExceptionKind, minutes: number, t: Translate) {
	return kind === "jarbschg_shift_span"
		? t("settings.contracts.reviews.youth.shiftSpanMinutes", "{minutes} min shift span", {
				minutes,
			})
		: t("settings.contracts.reviews.youth.nightMinutes", "{minutes} min at night", { minutes });
}

/**
 * Open JArbSchG night, Saturday, Sunday and holiday findings of employees under 18 (#1993). An
 * org admin records a statutory sector exception with a reason; it covers the shift as shown and
 * lifts its publication block. The unified Reviews inbox (#1994) shows it under Youth & Apprentice.
 */
export function YouthSectorExceptionsSection({
	organizationId,
	includeResolved = false,
	showWhenEmpty = false,
}: {
	organizationId: string;
	/** Also list findings a current sector exception documents. */
	includeResolved?: boolean;
	/** Show the card with an empty note instead of nothing (the domain filter is selected). */
	showWhenEmpty?: boolean;
}) {
	const { t } = useTranslate();
	const query = useQuery({
		queryKey: [...youthSectorExceptionsKey(organizationId), includeResolved],
		queryFn: async (): Promise<OpenYouthSectorException[]> => {
			const result = await listYouthSectorExceptionsAction({
				includeAcknowledged: includeResolved,
			});
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
	});
	const findings = query.data ?? [];
	if (query.isLoading || (findings.length === 0 && !query.isError && !showWhenEmpty)) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconMoonStars className="size-5" aria-hidden="true" />
					{t("settings.contracts.reviews.youth.title", "Youth protection: sector exceptions")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.reviews.youth.description",
						"Employees under 18 may work at night, on weekends or on public holidays only under a statutory sector exception (§§ 14, 16–18 JArbSchG). Record why it applies; it covers the shift as shown here.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{query.isError ? (
					<p className="text-destructive text-sm">
						{t(
							"settings.contracts.reviews.youth.loadFailed",
							"Could not load youth protection findings.",
						)}
					</p>
				) : findings.length === 0 ? (
					<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
						<IconInfoCircle className="size-4" aria-hidden="true" />
						{t(
							"settings.contracts.reviews.youth.empty",
							"No youth protection finding needs a sector exception.",
						)}
					</div>
				) : (
					<ul className="divide-y rounded-md border">
						{findings.map((finding) => (
							<YouthSectorExceptionItem
								key={finding.findingId}
								organizationId={organizationId}
								finding={finding}
							/>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

function YouthSectorExceptionItem({
	organizationId,
	finding,
}: {
	organizationId: string;
	finding: OpenYouthSectorException;
}) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	// Night work rests on a permission of § 14 JArbSchG, which the admin names (#2221).
	const night = finding.findingKind === "jarbschg_night_work";
	const mutation = useMutation({
		mutationFn: async (value: SectorExceptionInput) => {
			const result = await acknowledgeYouthSectorExceptionAction({
				employeeId: finding.employeeId,
				findingKind: finding.findingKind,
				subjectKey: finding.subjectKey,
				periodStart: finding.periodStart,
				expectedFingerprint: finding.inputFingerprint,
				reason: value.reason,
				legalNote: value.legalNote.trim() || null,
				section14Permission: night ? value.section14Permission || null : null,
			});
			if (!result.success) {
				throw new Error(actionErrorMessage(t, result, youthSectorExceptionRefusals));
			}
		},
		onSuccess: () => {
			toast.success(
				t("settings.contracts.reviews.youth.acknowledged", "Sector exception recorded"),
			);
			setOpen(false);
		},
		onError: (error) => toast.error(error.message),
		// A refused (changed) finding is refetched too, so the admin sees what changed; the
		// scheduler's compliance warnings show the finding as well.
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: youthSectorExceptionsKey(organizationId) }),
				queryClient.invalidateQueries({ queryKey: queryKeys.compliance.all }),
				invalidateStatutoryReviewViews(queryClient, organizationId),
			]),
	});
	const form = useForm({
		defaultValues: { reason: "", legalNote: "", section14Permission: "" } as SectorExceptionInput,
		onSubmit: async ({ value }) => {
			// A refusal is shown by onError; the form keeps what was entered.
			await mutation.mutateAsync(value).catch(() => undefined);
		},
	});

	return (
		<li
			className={cn(
				"flex flex-col gap-3 p-3",
				invalidatedItemClassName(finding.acknowledgementStatus),
			)}
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-medium">{finding.employeeName}</span>
				<Badge variant="outline">{kindLabel(finding.findingKind, t)}</Badge>
				<span className="text-muted-foreground text-sm tabular-nums">
					{formatPlainDate(parsePlainDate(finding.periodStart), locale, "dateMedium")}
				</span>
				{finding.used?.unit === "minutes" ? (
					<span className="text-muted-foreground text-sm tabular-nums">
						{usedMinutesLabel(finding.findingKind, finding.used.value, t)}
					</span>
				) : null}
				{finding.acknowledgementStatus === "stale" ? (
					<Badge variant="outline" className="border-warning/60 text-warning">
						{t("settings.contracts.reviews.youth.stale", "Changed since last acknowledged")}
					</Badge>
				) : null}
				{finding.acknowledgementStatus === "current" ? (
					<Badge variant="secondary">
						{t("settings.contracts.reviews.youth.documented", "Sector exception recorded")}
					</Badge>
				) : null}
				<span className="text-muted-foreground text-xs">{finding.legalReference}</span>
			</div>
			{finding.acknowledgementStatus === "stale" ? <InvalidatedAcknowledgementNotice /> : null}
			<StatutoryAcknowledgementHistory
				organizationId={organizationId}
				subject={{
					employeeId: finding.employeeId,
					acknowledgementKind: "jarbschg_sector_exception",
					findingKind: finding.findingKind,
					subjectKey: finding.subjectKey,
				}}
				currentInputFingerprint={finding.inputFingerprint}
				currentStatus={finding.acknowledgementStatus}
			/>
			{finding.acknowledgementStatus === "current" ? null : open ? (
				<form
					className="grid gap-3 sm:grid-cols-2"
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						void form.handleSubmit();
					}}
				>
					{night ? (
						<>
							<form.Field
								name="section14Permission"
								validators={{
									onSubmit: ({ value }) =>
										value
											? undefined
											: t(
													"settings.contracts.reviews.youth.section14PermissionRequired",
													"Choose the permission of § 14 JArbSchG the night work rests on.",
												),
								}}
							>
								{(field) => (
									<TFormItem className="gap-1.5 sm:col-span-2">
										<TFormLabel hasError={fieldHasError(field)}>
											{t(
												"settings.contracts.reviews.youth.section14PermissionLabel",
												"Which permission of § 14 JArbSchG applies?",
											)}
										</TFormLabel>
										<Select
											name={field.name}
											value={field.state.value || null}
											onValueChange={(value) =>
												field.handleChange((value ?? "") as Section14Permission | "")
											}
										>
											<TFormControl hasError={fieldHasError(field)}>
												<SelectTrigger className="w-full" onBlur={field.handleBlur}>
													<SelectValue
														placeholder={t(
															"settings.contracts.reviews.youth.section14PermissionPlaceholder",
															"Choose a permission",
														)}
													/>
												</SelectTrigger>
											</TFormControl>
											<SelectContent>
												{section14Permissions.map((permission) => (
													<SelectItem key={permission} value={permission}>
														{section14PermissionLabel(permission, t)}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<TFormMessage className="text-xs" field={field} />
									</TFormItem>
								)}
							</form.Field>
							{/* The acknowledgeable hours are the union of every § 14 permission for the
							    minor's age; that the chosen one applies, Abs. 4 does not exclude it and
							    the minor is past full-time schooling, the admin confirms. */}
							<p className="text-muted-foreground text-sm sm:col-span-2">
								{t(
									"settings.contracts.reviews.youth.nightConfirmsPermission",
									"Recording this confirms that the chosen permission applies to this work at the minor's age, and that § 14 Abs. 4 does not exclude it: no work after 20:00 under Abs. 2 Nr. 1–3 on the day before a vocational school day whose lessons start before 09:00. It also confirms that the minor is no longer subject to full-time compulsory schooling (§ 2 Abs. 3) or works during school holidays, at most four weeks per calendar year (§ 5 Abs. 4); otherwise the rules for children apply and no exception does.",
								)}
							</p>
						</>
					) : null}
					<form.Field
						name="reason"
						validators={{
							onSubmit: ({ value }) =>
								value.trim()
									? statutoryFreeTextTooLong(t, value)
									: t(
											"settings.contracts.reviews.youth.reasonRequired",
											"Explain which sector exception applies.",
										),
						}}
					>
						{(field) => (
							<TFormItem className="gap-1.5 sm:col-span-2">
								<TFormLabel hasError={fieldHasError(field)}>
									{t(
										"settings.contracts.reviews.youth.reason",
										"Why does a sector exception apply?",
									)}
								</TFormLabel>
								<TFormControl hasError={fieldHasError(field)}>
									<Textarea
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
									/>
								</TFormControl>
								<TFormMessage className="text-xs" field={field} />
							</TFormItem>
						)}
					</form.Field>
					<form.Field
						name="legalNote"
						validators={{ onSubmit: ({ value }) => statutoryFreeTextTooLong(t, value) }}
					>
						{(field) => (
							<TFormItem className="gap-1.5 sm:col-span-2">
								<TFormLabel hasError={fieldHasError(field)}>
									{t(
										"settings.contracts.reviews.youth.legalNote",
										"Legal basis (optional), e.g. § 14 Abs. 2 Nr. 1 JArbSchG",
									)}
								</TFormLabel>
								<TFormControl hasError={fieldHasError(field)}>
									<Input
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
									/>
								</TFormControl>
								<TFormMessage className="text-xs" field={field} />
							</TFormItem>
						)}
					</form.Field>
					<div className="flex gap-2 sm:col-span-2">
						<Button type="submit" size="sm" disabled={mutation.isPending}>
							{mutation.isPending ? (
								<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
							) : (
								<IconShieldCheck className="mr-1.5 size-4" aria-hidden="true" />
							)}
							{t("settings.contracts.reviews.youth.confirm", "Record sector exception")}
						</Button>
						<Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
							{t("common.cancel", "Cancel")}
						</Button>
					</div>
				</form>
			) : (
				<div>
					<Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
						<IconShieldCheck className="mr-1.5 size-4" aria-hidden="true" />
						{t("settings.contracts.reviews.youth.acknowledge", "Record sector exception…")}
					</Button>
				</div>
			)}
		</li>
	);
}
