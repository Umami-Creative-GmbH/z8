"use client";

import { IconCalendarOff, IconInfoCircle, IconLoader2, IconTrash } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	listMaternityProtectionRecordsAction,
	listOwnMaternityProtectionRecordsAction,
	recordMaternityLimitsPeriodAction,
	recordMaternityWorkBanAction,
	voidMaternityProtectionRecordAction,
} from "@/app/[locale]/(app)/settings/employees/maternity-protection-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDateRange } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import {
	MATERNITY_LIMITS_MAX_DAYS,
	MATERNITY_RECORD_MAX_DAYS,
	type MaternityWorkBanKind,
} from "@/lib/statutory/maternity/protection-record-kinds";
import type {
	MaternityProtectionRecordView,
	MaternityProtectionRefusal,
} from "@/lib/statutory/maternity/protection-records";
import { MaternityAuthorizationsSection } from "./maternity-authorizations-section";
import { MaternityEveningEndingsSection } from "./maternity-evening-endings-section";
import { MaternityWillingnessSection } from "./maternity-willingness-section";

type Translate = ReturnType<typeof useTranslate>["t"];

/**
 * Maternity protection records (#2115). `employee`: an org admin records and voids an employee's
 * work-ban and limits periods (#2117; dates only: no note, no reason, no health detail) and attests
 * willingness in a waivable work ban (#2116), and records what ends the evening exception (#2119) and the authority's authorizations (#2121). `self`: the employee reads her own records and declares or revokes her
 * willingness; nothing when she has none.
 */
type MaternityProtectionCardProps =
	| { readonly view: "employee"; readonly organizationId: string; readonly employeeId: string }
	// `employeeId`: the viewer's own, so a cached read is never shown to another account.
	| { readonly view: "self"; readonly organizationId: string; readonly employeeId: string };

const queryKey = (
	view: MaternityProtectionCardProps["view"],
	organizationId: string,
	employeeId: string,
) => ["maternity-protection", view, organizationId, employeeId];

function recordLabel(record: MaternityProtectionRecordView, t: Translate): string {
	if (record.recordKind === "work_ban") {
		return record.workBanKind === "mandatory"
			? t("settings.maternityProtection.kind.mandatoryWorkBan", "Mandatory work ban")
			: t("settings.maternityProtection.kind.waivableWorkBan", "Work ban (waivable)");
	}
	return t("settings.maternityProtection.kind.limitsPeriod", "Working-time limits");
}

export function MaternityProtectionCard(props: MaternityProtectionCardProps) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const query = useQuery({
		queryKey: queryKey(props.view, props.organizationId, props.employeeId),
		queryFn: async () => {
			const result =
				props.view === "self"
					? await listOwnMaternityProtectionRecordsAction()
					: await listMaternityProtectionRecordsAction({ employeeId: props.employeeId });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
		staleTime: 30 * 1000,
	});
	const records = query.data ?? [];
	if (props.view === "self" && records.length === 0 && !query.isError) return null;
	const hasLimitsPeriod = records.some(
		(record) => record.recordKind === "limits_period" && !record.voidedAt,
	);

	return (
		<Card layout={props.view === "employee" ? "split" : "default"}>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconCalendarOff className="size-5 text-primary" aria-hidden="true" />
					{t("settings.maternityProtection.title", "Maternity protection")}
				</CardTitle>
				<CardDescription>
					{props.view === "self"
						? t(
								"settings.maternityProtection.selfDescriptionLimits",
								"Your recorded protection periods. No work can be planned for you in a work-ban period, unless it is waivable and you declare that you are willing to work. Working-time limits apply to your shifts in a limits period.",
							)
						: t(
								"settings.maternityProtection.description",
								"Only org admins see these records. Planners and managers only learn that a shift conflicts with a work restriction.",
							)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{query.isError ? (
					<p className="text-destructive text-sm" role="alert">
						{query.error.message}
					</p>
				) : null}
				{query.isPending ? (
					<IconLoader2 className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
				) : records.length === 0 ? (
					query.isError ? null : (
						<p className="text-muted-foreground text-sm">
							{t("settings.maternityProtection.empty", "No protection periods recorded.")}
						</p>
					)
				) : (
					<ul className="divide-y rounded-md border">
						{records.map((record) => (
							<li
								key={record.id}
								className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
							>
								<div className="flex flex-wrap items-center gap-2">
									<span className="font-medium">{recordLabel(record, t)}</span>
									<span className="text-muted-foreground tabular-nums">
										{formatPlainDateRange(
											parsePlainDate(record.startsOn),
											parsePlainDate(record.endsOn),
											locale,
											"dateMedium",
										)}
									</span>
									{record.voidedAt ? (
										<Badge variant="outline">
											{t("settings.maternityProtection.voided", "Voided")}
										</Badge>
									) : null}
								</div>
								{props.view === "employee" && !record.voidedAt ? (
									<VoidRecordButton
										organizationId={props.organizationId}
										employeeId={props.employeeId}
										recordId={record.id}
									/>
								) : null}
								{record.willingness ? (
									<MaternityWillingnessSection
										view={props.view}
										employeeId={props.employeeId}
										recordId={record.id}
										voided={record.voidedAt !== null}
										willingness={record.willingness}
										queryKey={queryKey(props.view, props.organizationId, props.employeeId)}
									/>
								) : null}
							</li>
						))}
					</ul>
				)}
				{props.view === "employee" ? (
					<>
						<MaternityEveningEndingsSection
							organizationId={props.organizationId}
							employeeId={props.employeeId}
							canRecord={hasLimitsPeriod}
						/>
						<MaternityAuthorizationsSection
							organizationId={props.organizationId}
							employeeId={props.employeeId}
							canRecord={hasLimitsPeriod}
						/>
						<RecordPeriodForm organizationId={props.organizationId} employeeId={props.employeeId} />
					</>
				) : null}
			</CardContent>
		</Card>
	);
}

const periodKinds = ["mandatory", "waivable", "limits"] as const satisfies readonly (
	| MaternityWorkBanKind
	| "limits"
)[];
interface PeriodFormValues {
	readonly kind: (typeof periodKinds)[number];
	readonly startsOn: string;
	readonly endsOn: string;
}

/** A refused range, shown at the last day: it alone, or with the first one, is wrong. */
class PeriodRangeError extends Error {}

function VoidRecordButton({
	organizationId,
	employeeId,
	recordId,
}: {
	organizationId: string;
	employeeId: string;
	recordId: string;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [confirming, setConfirming] = useState(false);
	const mutation = useMutation({
		mutationFn: async () => {
			const result = await voidMaternityProtectionRecordAction({ employeeId, recordId });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
		},
		onSuccess: () => {
			toast.success(t("settings.maternityProtection.voidedToast", "Protection period voided"));
			void queryClient.invalidateQueries({
				queryKey: queryKey("employee", organizationId, employeeId),
			});
		},
		onError: (error) => toast.error(error.message),
	});
	if (!confirming) {
		return (
			<Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>
				<IconTrash className="mr-1.5 size-4" aria-hidden="true" />
				{t("settings.maternityProtection.void", "Void")}
			</Button>
		);
	}
	return (
		<div className="flex gap-2">
			<Button
				type="button"
				size="sm"
				variant="destructive"
				disabled={mutation.isPending}
				onClick={() => mutation.mutate()}
			>
				{mutation.isPending ? (
					<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
				) : null}
				{t("settings.maternityProtection.confirmVoid", "Confirm void")}
			</Button>
			<Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
				{t("common.cancel", "Cancel")}
			</Button>
		</div>
	);
}

function RecordPeriodForm({
	organizationId,
	employeeId,
}: {
	organizationId: string;
	employeeId: string;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async ({ kind, ...dates }: PeriodFormValues) => {
			const result =
				kind === "limits"
					? await recordMaternityLimitsPeriodAction({ employeeId, ...dates })
					: await recordMaternityWorkBanAction({ employeeId, banKind: kind, ...dates });
			if (result.success) return;
			if (result.refusal === ("statutory_invalid_range" satisfies MaternityProtectionRefusal)) {
				throw new PeriodRangeError(
					t(
						"settings.maternityProtection.refusal.invalidRange",
						"The last day must not be before the first day, and the period may cover at most {days} days.",
						{ days: kind === "limits" ? MATERNITY_LIMITS_MAX_DAYS : MATERNITY_RECORD_MAX_DAYS },
					),
				);
			}
			throw new Error(actionErrorMessage(t, result));
		},
		onSuccess: () => {
			toast.success(t("settings.maternityProtection.periodRecorded", "Protection period recorded"));
			form.reset();
			void queryClient.invalidateQueries({
				queryKey: queryKey("employee", organizationId, employeeId),
			});
		},
		onError: (error) => {
			if (!(error instanceof PeriodRangeError)) toast.error(error.message);
		},
	});
	const rangeError = mutation.error instanceof PeriodRangeError ? mutation.error.message : null;
	const form = useForm({
		// What is entered next is not what was refused.
		listeners: {
			onChange: () => {
				if (mutation.isError) mutation.reset();
			},
		},
		defaultValues: { kind: "mandatory", startsOn: "", endsOn: "" } as PeriodFormValues,
		onSubmit: async ({ value }) => {
			// A refusal is shown at the last day or by onError; the form keeps what was entered.
			await mutation.mutateAsync(value).catch(() => undefined);
		},
	});

	return (
		<form
			className="space-y-3 rounded-md border p-3"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void form.handleSubmit();
			}}
		>
			<p className="font-medium text-sm">
				{t("settings.maternityProtection.form.periodTitle", "Record a protection period")}
			</p>
			<form.Field name="kind">
				{(field) => (
					<TFormItem className="gap-3">
						<TFormControl hasError={fieldHasError(field)}>
							<RadioGroup
								aria-label={t("settings.maternityProtection.form.kind", "Kind of period")}
								value={field.state.value}
								onValueChange={(value) =>
									field.handleChange(
										periodKinds.find((candidate) => candidate === value) ?? "mandatory",
									)
								}
							>
								<Label className="flex items-center gap-2 font-normal">
									<RadioGroupItem value="mandatory" />
									{t(
										"settings.maternityProtection.form.mandatory",
										"Mandatory: no work may be planned",
									)}
								</Label>
								<Label className="flex items-center gap-2 font-normal">
									<RadioGroupItem value="waivable" />
									{t(
										"settings.maternityProtection.form.waivable",
										"Waivable: work may be planned while the employee is willing",
									)}
								</Label>
								<Label className="flex items-center gap-2 font-normal">
									<RadioGroupItem value="limits" />
									{t(
										"settings.maternityProtection.form.limits",
										"Working-time limits: work may be planned within the statutory limits",
									)}
								</Label>
							</RadioGroup>
						</TFormControl>
						<div className="flex gap-2 rounded-md bg-muted/50 p-2 text-muted-foreground text-xs">
							<IconInfoCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							<TFormDescription className="text-xs">
								{field.state.value === "mandatory"
									? t(
											"settings.maternityProtection.form.guidance",
											"Enter the effective dates only; Z8 computes no period and does not record which case applies. Statutory guidance: after the birth 8 weeks, or 12 weeks after a premature or multiple birth or, on the employee's request, when a disability of the child is medically established within the 8 weeks, plus the days of the protection period before the birth that an early delivery cut short. A total ban by a medical certificate covers the dates it names. To correct a date, void the period and record a new one.",
										)
									: field.state.value === "limits"
										? t(
												"settings.maternityProtection.form.limitsGuidance",
												"Enter the effective dates only, both required; Z8 does not record which case applies. The statutory limits apply on these days: at most 8.5 hours a day and 90 hours in any 14 consecutive days (under 18: 8 and 80), at least 11 hours of uninterrupted rest, no work between 20:00 and 06:00, and none on Sundays and public holidays (exceptions until 22:00 and for Sundays and holidays are acknowledged in Reviews & Conflicts; overtime and night work need an authorization recorded below). Public holidays are those assigned to the employee in the holiday settings; without any, only Sundays are judged. Publishing a shift that breaks one is refused. To correct a date, void the period and record a new one.",
											)
										: t(
												"settings.maternityProtection.form.waivableGuidance",
												"Enter the effective dates only; Z8 computes no period and does not record which case applies. Statutory guidance: 6 weeks before the expected birth, up to the day of birth; after a pregnancy loss 2, 6 or 8 weeks from the 13th, 17th or 20th week. No work may be planned until the employee declares that she is willing; she can revoke at any time. To correct a date, void the period and record a new one, which needs a new declaration.",
											)}
							</TFormDescription>
						</div>
					</TFormItem>
				)}
			</form.Field>
			<div className="grid gap-3 @2xl/main:grid-cols-2">
				<form.Field name="startsOn">
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field)}>
								{t("settings.maternityProtection.form.startsOn", "First day")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field)}>
								<Input
									type="date"
									required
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
				<form.Field name="endsOn">
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field) || rangeError !== null}>
								{t("settings.maternityProtection.form.endsOn", "Last day")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field) || rangeError !== null}>
								<Input
									type="date"
									required
									name={field.name}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</TFormControl>
							<TFormMessage field={field}>{rangeError}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
			</div>
			<Button type="submit" size="sm" disabled={mutation.isPending}>
				{mutation.isPending ? (
					<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
				) : null}
				{t("settings.maternityProtection.form.submit", "Record period")}
			</Button>
		</form>
	);
}
