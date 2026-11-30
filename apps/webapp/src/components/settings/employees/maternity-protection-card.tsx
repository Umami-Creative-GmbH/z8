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
	recordMaternityWorkBanAction,
	voidMaternityProtectionRecordAction,
} from "@/app/[locale]/(app)/settings/employees/maternity-protection-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDateRange } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { MaternityWorkBanKind } from "@/lib/statutory/maternity/protection-record-kinds";
import type { MaternityProtectionRecordView } from "@/lib/statutory/maternity/protection-records";
import { MaternityWillingnessSection } from "./maternity-willingness-section";

type Translate = ReturnType<typeof useTranslate>["t"];

/**
 * Maternity protection records (#2115). `employee`: an org admin records and voids an employee's
 * work-ban periods (dates only: no note, no reason, no health detail) and attests willingness in a
 * waivable one (#2116). `self`: the employee reads her own records and declares or revokes her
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
	if (props.view === "self" && records.length === 0) return null;

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconCalendarOff className="size-5 text-primary" aria-hidden="true" />
					{t("settings.maternityProtection.title", "Maternity protection")}
				</CardTitle>
				<CardDescription>
					{props.view === "self"
						? t(
								"settings.maternityProtection.selfDescriptionWaivable",
								"Your recorded protection periods. No work can be planned for you in a work-ban period, unless it is waivable and you declare that you are willing to work.",
							)
						: t(
								"settings.maternityProtection.description",
								"Only org admins see these records. Planners and managers only learn that a shift conflicts with a work restriction.",
							)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{query.isPending ? (
					<IconLoader2 className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
				) : query.isError ? (
					<p className="text-destructive text-sm" role="alert">
						{query.error.message}
					</p>
				) : records.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						{t("settings.maternityProtection.empty", "No protection periods recorded.")}
					</p>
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
					<RecordWorkBanForm organizationId={props.organizationId} employeeId={props.employeeId} />
				) : null}
			</CardContent>
		</Card>
	);
}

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

function RecordWorkBanForm({
	organizationId,
	employeeId,
}: {
	organizationId: string;
	employeeId: string;
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (value: {
			banKind: MaternityWorkBanKind;
			startsOn: string;
			endsOn: string;
		}) => {
			const result = await recordMaternityWorkBanAction({ employeeId, ...value });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
		},
		onSuccess: () => {
			toast.success(t("settings.maternityProtection.recorded", "Work-ban period recorded"));
			form.reset();
			void queryClient.invalidateQueries({
				queryKey: queryKey("employee", organizationId, employeeId),
			});
		},
		onError: (error) => toast.error(error.message),
	});
	const form = useForm({
		defaultValues: { banKind: "mandatory" as MaternityWorkBanKind, startsOn: "", endsOn: "" },
		onSubmit: async ({ value }) => {
			// A refusal is shown by onError; the form keeps what was entered.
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
				{t("settings.maternityProtection.form.workBanTitle", "Record a work-ban period")}
			</p>
			<form.Field name="banKind">
				{(field) => (
					<>
						<RadioGroup
							aria-label={t("settings.maternityProtection.form.banKind", "Kind of work ban")}
							value={field.state.value}
							onValueChange={(value) =>
								field.handleChange(value === "waivable" ? "waivable" : "mandatory")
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
						</RadioGroup>
						<div className="flex gap-2 rounded-md bg-muted/50 p-2 text-muted-foreground text-xs">
							<IconInfoCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							<p>
								{field.state.value === "mandatory"
									? t(
											"settings.maternityProtection.form.guidance",
											"Enter the effective dates only; Z8 computes no period. Statutory guidance: after the birth 8 weeks, or 12 weeks after a premature or multiple birth, plus the days of the protection period before the birth that an early delivery cut short. A total ban by a medical certificate covers the dates it names. To correct a date, void the period and record a new one.",
										)
									: t(
											"settings.maternityProtection.form.waivableGuidance",
											"Enter the effective dates only; Z8 computes no period and does not record which case applies. Statutory guidance: 6 weeks before the expected birth, up to the day of birth; after a pregnancy loss 2, 6 or 8 weeks from the 13th, 17th or 20th week. No work may be planned until the employee declares that she is willing; she can revoke at any time. To correct a date, void the period and record a new one, which needs a new declaration.",
										)}
							</p>
						</div>
					</>
				)}
			</form.Field>
			<div className="grid gap-3 sm:grid-cols-2">
				<form.Field name="startsOn">
					{(field) => (
						<div className="space-y-1.5">
							<Label htmlFor="maternity-work-ban-starts">
								{t("settings.maternityProtection.form.startsOn", "First day")}
							</Label>
							<Input
								id="maternity-work-ban-starts"
								type="date"
								required
								value={field.state.value}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</div>
					)}
				</form.Field>
				<form.Field name="endsOn">
					{(field) => (
						<div className="space-y-1.5">
							<Label htmlFor="maternity-work-ban-ends">
								{t("settings.maternityProtection.form.endsOn", "Last day")}
							</Label>
							<Input
								id="maternity-work-ban-ends"
								type="date"
								required
								value={field.state.value}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</div>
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
