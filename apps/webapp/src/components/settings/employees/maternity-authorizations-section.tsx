"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	listMaternityAuthorizationsAction,
	recordMaternityAuthorizationAction,
	voidMaternityAuthorizationAction,
} from "@/app/[locale]/(app)/settings/employees/maternity-protection-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate, formatPlainDateRange } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type {
	MaternityAuthorizationInput,
	MaternityAuthorizationRefusal,
	MaternityAuthorizationView,
} from "@/lib/statutory/maternity/authorization-records";
import { MATERNITY_AUTHORITY_MAX_LENGTH } from "@/lib/statutory/maternity/protection-record-kinds";

const refusals = {
	maternity_authorization_scope: [
		"settings.maternityProtection.authorizations.refusal.scope",
		"Choose overtime, night work or both.",
	],
	maternity_authorization_authority: [
		"settings.maternityProtection.authorizations.refusal.authority",
		"Enter the name of the authority.",
	],
	maternity_authorization_decision: [
		"settings.maternityProtection.authorizations.refusal.decision",
		"The decision date must not be in the future.",
	],
	maternity_authorization_validity: [
		"settings.maternityProtection.authorizations.refusal.validity",
		"The validity must start on or after the decision date, end on or after its start and cover at most two years.",
	],
	maternity_authorization_no_limits_period: [
		"settings.maternityProtection.authorizations.refusal.noLimitsPeriod",
		"Record a working-time limits period on these days first.",
	],
} as const satisfies RefusalMessages<MaternityAuthorizationRefusal>;

type Translate = ReturnType<typeof useTranslate>["t"];

function scopeLabel(authorization: MaternityAuthorizationView, t: Translate): string {
	if (!authorization.coversNightWork) {
		return t("settings.maternityProtection.authorizations.overtime", "Overtime");
	}
	return authorization.coversOvertime
		? t("settings.maternityProtection.authorizations.both", "Overtime and night work")
		: t("settings.maternityProtection.authorizations.nightWork", "Night work (22:00 to 06:00)");
}

const emptyForm: MaternityAuthorizationInput = {
	coversOvertime: false,
	coversNightWork: false,
	authority: "",
	decidedOn: "",
	validFrom: "",
	validUntil: "",
};

/**
 * The authority's time-limited authorizations for an employee's overtime or night work (#2121), for org
 * admins. One is voided, never edited. Without a limits period existing ones stay listed and can be voided
 * (they apply to any later one); with none of them either, nothing is shown.
 */
export function MaternityAuthorizationsSection({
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
	const queryKey = ["maternity-authorizations", organizationId, employeeId];
	const query = useQuery({
		queryKey,
		queryFn: async () => {
			const result = await listMaternityAuthorizationsAction({ employeeId });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
		staleTime: 30 * 1000,
	});
	if (!canRecord && !query.isError && !query.data?.length) return null;
	return (
		<div className="space-y-2 rounded-md border p-3 text-sm">
			<p className="font-medium">
				{t(
					"settings.maternityProtection.authorizations.title",
					"Authorizations for overtime and night work",
				)}
			</p>
			<p className="text-muted-foreground text-xs">
				{t(
					"settings.maternityProtection.authorizations.description",
					"A decision of the authority that allows overtime or work between 22:00 and 06:00 covers only work that lies whole within its validity. It covers no work ban, no shortened rest, no evening work from 20:00 to 22:00 and no work on Sundays and holidays. Published shifts stay published and are listed as conflicts when it no longer covers them. If the validity changes, void it and record a new one.",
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
					{query.data.length > 0 ? (
						<ul className="space-y-1">
							{query.data.map((authorization) => (
								<li key={authorization.id} className="flex flex-wrap items-center gap-2 text-xs">
									<span className="font-medium">{scopeLabel(authorization, t)}</span>
									<span className="tabular-nums">
										{formatPlainDateRange(
											parsePlainDate(authorization.validFrom),
											parsePlainDate(authorization.validUntil),
											locale,
											"dateMedium",
										)}
									</span>
									<span className="text-muted-foreground">
										{authorization.authority}
										{" · "}
										{formatPlainDate(parsePlainDate(authorization.decidedOn), locale, "dateMedium")}
									</span>
									{authorization.voidedAt ? (
										<Badge variant="outline">
											{t("settings.maternityProtection.voided", "Voided")}
										</Badge>
									) : (
										<VoidAuthorizationButton
											employeeId={employeeId}
											authorizationId={authorization.id}
											queryKey={queryKey}
										/>
									)}
								</li>
							))}
						</ul>
					) : null}
					{canRecord ? (
						<RecordAuthorizationForm employeeId={employeeId} queryKey={queryKey} />
					) : null}
				</>
			)}
		</div>
	);
}

function VoidAuthorizationButton({
	employeeId,
	authorizationId,
	queryKey,
}: {
	readonly employeeId: string;
	readonly authorizationId: string;
	readonly queryKey: readonly string[];
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [confirming, setConfirming] = useState(false);
	const mutation = useMutation({
		mutationFn: async () => {
			const result = await voidMaternityAuthorizationAction({ employeeId, authorizationId });
			if (!result.success) throw new Error(actionErrorMessage(t, result));
		},
		onSuccess: () =>
			toast.success(
				t("settings.maternityProtection.authorizations.voided", "Authorization voided"),
			),
		onError: (error) => toast.error(error.message),
		// Also after a refusal: another admin may have voided it meanwhile.
		onSettled: () => queryClient.invalidateQueries({ queryKey }),
	});
	if (!confirming) {
		return (
			<Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
				{t("settings.maternityProtection.void", "Void")}
			</Button>
		);
	}
	return (
		<span className="flex gap-2">
			<Button
				type="button"
				size="sm"
				variant="destructive"
				disabled={mutation.isPending}
				onClick={() => mutation.mutate()}
			>
				{t("settings.maternityProtection.confirmVoid", "Confirm void")}
			</Button>
			<Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
				{t("common.cancel", "Cancel")}
			</Button>
		</span>
	);
}

function RecordAuthorizationForm({
	employeeId,
	queryKey,
}: {
	readonly employeeId: string;
	readonly queryKey: readonly string[];
}) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const mutation = useMutation({
		mutationFn: async (value: MaternityAuthorizationInput) => {
			const result = await recordMaternityAuthorizationAction({ employeeId, ...value });
			if (!result.success) throw new Error(actionErrorMessage(t, result, refusals));
		},
		onSuccess: () => {
			toast.success(
				t("settings.maternityProtection.authorizations.recorded", "Authorization recorded"),
			);
			form.reset();
			void queryClient.invalidateQueries({ queryKey });
		},
		onError: (error) => toast.error(error.message),
	});
	const form = useForm({
		defaultValues: emptyForm,
		onSubmit: async ({ value }) => {
			// A refusal is shown by onError; the form keeps what was entered.
			await mutation.mutateAsync(value).catch(() => undefined);
		},
	});
	const scopes = [
		{
			name: "coversOvertime",
			label: t("settings.maternityProtection.authorizations.overtime", "Overtime"),
		},
		{
			name: "coversNightWork",
			label: t(
				"settings.maternityProtection.authorizations.nightWork",
				"Night work (22:00 to 06:00)",
			),
		},
	] as const;
	const dates = [
		{
			name: "decidedOn",
			label: t("settings.maternityProtection.authorizations.decidedOn", "Decision date"),
		},
		{
			name: "validFrom",
			label: t("settings.maternityProtection.authorizations.validFrom", "Valid from"),
		},
		{
			name: "validUntil",
			label: t("settings.maternityProtection.authorizations.validUntil", "Valid until (last day)"),
		},
	] as const;
	return (
		<form
			className="space-y-3"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void form.handleSubmit();
			}}
		>
			<div className="flex flex-wrap gap-4">
				{scopes.map(({ name, label }) => (
					<form.Field key={name} name={name}>
						{(field) => (
							<TFormItem>
								<div className="flex items-center gap-2">
									<TFormControl hasError={fieldHasError(field)}>
										<Checkbox
											name={field.name}
											checked={field.state.value}
											onBlur={field.handleBlur}
											onCheckedChange={(checked) => field.handleChange(checked === true)}
										/>
									</TFormControl>
									<TFormLabel className="font-normal" hasError={fieldHasError(field)}>
										{label}
									</TFormLabel>
								</div>
								<TFormMessage field={field} />
							</TFormItem>
						)}
					</form.Field>
				))}
			</div>
			<form.Field name="authority">
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={fieldHasError(field)}>
							{t("settings.maternityProtection.authorizations.authority", "Authority (name only)")}
						</TFormLabel>
						<TFormControl hasError={fieldHasError(field)}>
							<Input
								required
								maxLength={MATERNITY_AUTHORITY_MAX_LENGTH}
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
			<div className="grid gap-3 @2xl/main:grid-cols-3">
				{dates.map(({ name, label }) => (
					<form.Field key={name} name={name}>
						{(field) => (
							<TFormItem>
								<TFormLabel hasError={fieldHasError(field)}>{label}</TFormLabel>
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
				))}
			</div>
			<Button type="submit" size="sm" disabled={mutation.isPending}>
				{mutation.isPending ? (
					<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
				) : null}
				{t("settings.maternityProtection.authorizations.submit", "Record authorization")}
			</Button>
		</form>
	);
}
