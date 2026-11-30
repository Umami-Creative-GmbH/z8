"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useState } from "react";
import { toast } from "sonner";
import {
	attestWillingnessAction,
	recordOwnWillingnessAction,
} from "@/app/[locale]/(app)/settings/employees/maternity-protection-actions";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { formatInstant } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type { MaternityWillingnessEventKind } from "@/lib/statutory/maternity/protection-record-kinds";
import type {
	MaternityWillingnessRefusal,
	WillingnessView,
} from "@/lib/statutory/maternity/willingness-events";

const refusals = {
	maternity_willingness_not_accepted: [
		"settings.maternityProtection.willingness.refusal.notAccepted",
		"This period accepts no declaration.",
	],
	maternity_willingness_effective_time: [
		"settings.maternityProtection.willingness.refusal.effectiveTime",
		"Choose an effective time that exists. A revocation cannot take effect in the past.",
	],
	maternity_willingness_unchanged: [
		"settings.maternityProtection.willingness.refusal.unchanged",
		"This would change nothing. Reload to see the current state.",
	],
} as const satisfies RefusalMessages<MaternityWillingnessRefusal>;

type Translate = ReturnType<typeof useTranslate>["t"];

/** What the server accepts: what she enters takes effect now, what is attested at a given time. */
function offeredEventKinds(
	view: "employee" | "self",
	{ accepts }: WillingnessView,
): MaternityWillingnessEventKind[] {
	const declaration = view === "self" ? accepts.declarationNow : accepts.attestedDeclaration;
	return [
		...(declaration ? (["declaration"] as const) : []),
		...(accepts.revocation ? (["revocation"] as const) : []),
	];
}

function statusText(
	{ status, changesAt }: WillingnessView,
	dateTime: (value: Date) => string,
	t: Translate,
): string {
	if (status === "ended") {
		return t("settings.maternityProtection.willingness.ended", "Period ended");
	}
	if (status === "scheduled" && changesAt) {
		return t(
			"settings.maternityProtection.willingness.scheduled",
			"Not willing to work yet, willing from {effective}",
			{ effective: dateTime(changesAt) },
		);
	}
	if (status === "willing") {
		return changesAt
			? t(
					"settings.maternityProtection.willingness.willingUntil",
					"Willing to work until {effective}",
					{ effective: dateTime(changesAt) },
				)
			: t("settings.maternityProtection.willingness.willing", "Willing to work");
	}
	return t("settings.maternityProtection.willingness.notWilling", "Not willing to work");
}

interface MaternityWillingnessSectionProps {
	readonly view: "employee" | "self";
	readonly employeeId: string;
	readonly recordId: string;
	/** A voided record's willingness lifts nothing any more; its events stay readable. */
	readonly voided: boolean;
	readonly willingness: WillingnessView;
	/** The records' query, refreshed after an event. */
	readonly queryKey: readonly string[];
}

/**
 * Willingness in a waivable work-ban period (#2116): the employee declares (after confirming) and
 * revokes (at once) for herself, an org admin attests with an effective time. Both read the events,
 * also those of a voided record.
 */
export function MaternityWillingnessSection(props: MaternityWillingnessSectionProps) {
	const { t } = useTranslate();
	const locale = useTolgee(["language"]).getLanguage() ?? "en";
	const timeFormat = useTimeFormat();
	const { willingness, voided } = props;
	if (voided && willingness.events.length === 0) return null;
	const dateTime = (value: Date) =>
		formatInstant(
			instantFromDate(value),
			{ locale, timezone: willingness.timezone, timeFormat },
			"dateTimeMedium",
		);
	const eventKinds = voided ? [] : offeredEventKinds(props.view, willingness);
	return (
		<div className="w-full space-y-2 text-xs">
			{voided ? null : (
				<p className="text-muted-foreground">{statusText(willingness, dateTime, t)}</p>
			)}
			{willingness.events.length > 0 ? (
				<ul className="space-y-1">
					{willingness.events.map((event) => {
						const effective = dateTime(event.effectiveAt);
						const provenance =
							event.provenance === "employee_declaration"
								? event.eventKind === "declaration"
									? t("settings.maternityProtection.willingness.declaredSelf", "Declared in Z8")
									: t("settings.maternityProtection.willingness.revokedSelf", "Revoked in Z8")
								: event.eventKind === "declaration"
									? t(
											"settings.maternityProtection.willingness.declaredAttested",
											"Declaration attested by an org admin",
										)
									: t(
											"settings.maternityProtection.willingness.revokedAttested",
											"Revocation attested by an org admin",
										);
						return (
							<li key={event.id} className="tabular-nums">
								{t(
									"settings.maternityProtection.willingness.event",
									"{provenance}, effective {effective}",
									{ provenance, effective },
								)}
							</li>
						);
					})}
				</ul>
			) : null}
			{props.view === "self" && !voided && willingness.announcedRevocationAt ? (
				<p>
					{t(
						"settings.maternityProtection.willingness.announcedRevocation",
						"A revocation takes effect {effective}, by the time this period starts. You can declare your willingness again from then on.",
						{ effective: dateTime(willingness.announcedRevocationAt) },
					)}
				</p>
			) : null}
			{eventKinds.length > 0 ? (
				<div className="flex flex-wrap items-start gap-2">
					{eventKinds.map((eventKind) =>
						props.view === "self" ? (
							<OwnWillingnessButton key={eventKind} {...props} eventKind={eventKind} />
						) : (
							<AttestWillingnessForm key={eventKind} {...props} eventKind={eventKind} />
						),
					)}
				</div>
			) : null}
		</div>
	);
}

function OwnWillingnessButton({
	recordId,
	queryKey,
	eventKind,
}: MaternityWillingnessSectionProps & { eventKind: MaternityWillingnessEventKind }) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [confirming, setConfirming] = useState(false);
	const mutation = useMutation({
		mutationFn: async () => {
			const result = await recordOwnWillingnessAction({ recordId, eventKind });
			if (!result.success) throw new Error(actionErrorMessage(t, result, refusals));
		},
		onSuccess: () =>
			toast.success(
				eventKind === "declaration"
					? t("settings.maternityProtection.willingness.declaredToast", "Willingness declared")
					: t("settings.maternityProtection.willingness.revokedToast", "Willingness revoked"),
			),
		onError: (error) => toast.error(error.message),
		// Also after a refusal: an org admin may have recorded something meanwhile.
		onSettled: () => queryClient.invalidateQueries({ queryKey }),
	});
	const spinner = mutation.isPending ? (
		<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
	) : null;
	if (eventKind === "revocation") {
		return (
			<Button
				type="button"
				size="sm"
				variant="outline"
				disabled={mutation.isPending}
				onClick={() => mutation.mutate()}
			>
				{spinner}
				{t("settings.maternityProtection.willingness.revoke", "Revoke willingness")}
			</Button>
		);
	}
	if (!confirming) {
		return (
			<Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>
				{t("settings.maternityProtection.willingness.declare", "Declare willingness")}
			</Button>
		);
	}
	return (
		<div className="space-y-2">
			<p>
				{t(
					"settings.maternityProtection.willingness.declareExplanation",
					"You declare that you are willing to work in this period, from now on. It is your free choice, and you can revoke it here at any time, effective immediately.",
				)}
			</p>
			<div className="flex gap-2">
				<Button
					type="button"
					size="sm"
					disabled={mutation.isPending}
					onClick={() => mutation.mutate()}
				>
					{spinner}
					{t("settings.maternityProtection.willingness.confirmDeclare", "Confirm declaration")}
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
					{t("common.cancel", "Cancel")}
				</Button>
			</div>
		</div>
	);
}

function AttestWillingnessForm({
	employeeId,
	recordId,
	willingness,
	queryKey,
	eventKind,
}: MaternityWillingnessSectionProps & { eventKind: MaternityWillingnessEventKind }) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const mutation = useMutation({
		mutationFn: async ({ effectiveFrom }: { effectiveFrom: string }) => {
			const [date, time] = effectiveFrom.split("T");
			const result = await attestWillingnessAction({
				employeeId,
				recordId,
				eventKind,
				effectiveAt: date && time ? { date, time: time.slice(0, 5) } : undefined,
			});
			if (!result.success) throw new Error(actionErrorMessage(t, result, refusals));
		},
		onSuccess: () => {
			setOpen(false);
			form.reset();
		},
		onSettled: () => queryClient.invalidateQueries({ queryKey }),
	});
	const acceptedNow =
		eventKind === "revocation"
			? willingness.accepts.revocation
			: willingness.accepts.declarationNow;
	const form = useForm({
		defaultValues: { effectiveFrom: "" },
		onSubmit: async ({ value }) => {
			// A refusal is shown below; the form keeps what was entered.
			await mutation.mutateAsync(value).catch(() => undefined);
		},
	});
	if (!open) {
		return (
			<Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
				{eventKind === "declaration"
					? t("settings.maternityProtection.willingness.attestDeclaration", "Attest declaration")
					: t("settings.maternityProtection.willingness.attestRevocation", "Attest revocation")}
			</Button>
		);
	}
	return (
		<form
			className="space-y-2 rounded-md border p-3"
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void form.handleSubmit();
			}}
		>
			<form.Field name="effectiveFrom">
				{(field) => {
					const hasError = fieldHasError(field) || mutation.isError;
					return (
						<TFormItem>
							<TFormLabel hasError={hasError}>
								{t(
									"settings.maternityProtection.willingness.effectiveFrom",
									"Effective from ({timezone})",
									{ timezone: willingness.timezone },
								)}
							</TFormLabel>
							<TFormControl hasError={hasError}>
								<Input
									type="datetime-local"
									required={!acceptedNow}
									name={field.name}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</TFormControl>
							<TFormDescription className="text-xs">
								{eventKind === "revocation"
									? t(
											"settings.maternityProtection.willingness.attestRevocationHint",
											"Leave empty for now. A revocation has effect for the future only; published shifts stay published and are listed as conflicts.",
										)
									: acceptedNow
										? t(
												"settings.maternityProtection.willingness.attestDeclarationHint",
												"Leave empty for now. You attest that the employee expressly declared her willingness; she sees this entry and can revoke it at any time.",
											)
										: t(
												"settings.maternityProtection.willingness.attestDeclarationTimeHint",
												"Enter a time from which she declared her willingness and is not willing yet; a revocation ends every declaration effective before it. You attest that the employee expressly declared her willingness; she sees this entry and can revoke it for the future at any time.",
											)}
							</TFormDescription>
							<TFormMessage field={field}>{mutation.error?.message}</TFormMessage>
						</TFormItem>
					);
				}}
			</form.Field>
			<div className="flex gap-2">
				<Button type="submit" size="sm" disabled={mutation.isPending}>
					{mutation.isPending ? (
						<IconLoader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
					) : null}
					{t("settings.maternityProtection.willingness.attest", "Record attestation")}
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
					{t("common.cancel", "Cancel")}
				</Button>
			</div>
		</form>
	);
}
