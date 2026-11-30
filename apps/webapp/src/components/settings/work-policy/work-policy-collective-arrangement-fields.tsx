"use client";

import { useStore } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
	agreedFreeSundaysFloor,
	type CollectiveArrangement,
	type CollectiveArrangementColumns,
	type CollectiveArrangementHolidayRule,
	type CollectiveArrangementInput,
	type CollectiveArrangementSector,
	collectiveArrangementOf,
	collectiveArrangementRefusals,
	MAX_AGREED_FREE_SUNDAYS,
	MAX_ARRANGEMENT_REFERENCE_LENGTH,
	MAX_HOLIDAY_WINDOW_DAYS,
	MIN_HOLIDAY_WINDOW_DAYS,
} from "@/lib/work-policy/collective-arrangement";
import type { WorkPolicyForm } from "./work-policy-dialog";

/** The § 12 ArbZG collective arrangement as the policy form edits it. */
export interface CollectiveArrangementFormValues {
	enabled: boolean;
	reference: string;
	sector: CollectiveArrangementSector | "";
	minFreeSundays: number | null;
	holidayRule: CollectiveArrangementHolidayRule;
	holidayWindowDays: number | null;
}

export const emptyCollectiveArrangement: CollectiveArrangementFormValues = {
	enabled: false,
	reference: "",
	sector: "",
	minFreeSundays: MAX_AGREED_FREE_SUNDAYS,
	holidayRule: "statutory",
	holidayWindowDays: null,
};

export function collectiveArrangementFormValues(
	regulation: CollectiveArrangementColumns | null,
): CollectiveArrangementFormValues {
	const arrangement = regulation ? collectiveArrangementOf(regulation) : null;
	return arrangement ? { enabled: true, ...arrangement } : emptyCollectiveArrangement;
}

/** What saving sends: null without an arrangement; a window only for a rule of its own. */
export function collectiveArrangementInput(
	values: CollectiveArrangementFormValues,
): CollectiveArrangementInput | null {
	if (!values.enabled) return null;
	return {
		reference: values.reference.trim(),
		sector: values.sector,
		// Never valid, so an empty field is refused.
		minFreeSundays: values.minFreeSundays ?? 0,
		holidayRule: values.holidayRule,
		holidayWindowDays: values.holidayRule === "own_window" ? values.holidayWindowDays : null,
	};
}

function parseWholeNumber(raw: string): number | null {
	const value = Number(raw);
	return raw.trim() === "" || Number.isNaN(value) ? null : value;
}

/**
 * The § 12 ArbZG collective arrangement of a work policy's regulation (#2125): reference, sector,
 * agreed free Sundays and what replaces a worked public holiday.
 */
export function WorkPolicyCollectiveArrangementFields({ form }: { form: WorkPolicyForm }) {
	const { t } = useTranslate();
	const enabled = useStore(form.store, (state) => state.values.collectiveArrangement.enabled);
	const sector = useStore(form.store, (state) => state.values.collectiveArrangement.sector);
	const holidayRule = useStore(
		form.store,
		(state) => state.values.collectiveArrangement.holidayRule,
	);
	const floor = agreedFreeSundaysFloor(sector);

	const messages: Record<keyof CollectiveArrangement, string> = {
		reference: t(
			"settings.workPolicies.collectiveArrangement.referenceRequired",
			"Enter the agreement the arrangement rests on",
		),
		sector: t("settings.workPolicies.collectiveArrangement.sectorRequired", "Choose the sector"),
		minFreeSundays: t(
			"settings.workPolicies.collectiveArrangement.minimumRange",
			"Enter a whole number from {min} to {max}",
			{ min: floor, max: MAX_AGREED_FREE_SUNDAYS },
		),
		holidayRule: t(
			"settings.workPolicies.collectiveArrangement.refusal.holidayRule",
			"Choose what replaces a worked public holiday.",
		),
		holidayWindowDays: t(
			"settings.workPolicies.collectiveArrangement.windowRange",
			"Enter a whole number of days from {min} to {max}",
			{ min: MIN_HOLIDAY_WINDOW_DAYS, max: MAX_HOLIDAY_WINDOW_DAYS },
		),
	};
	/** Checked when the form is submitted, and from then on as it is edited. */
	const submitError = (
		field: keyof CollectiveArrangement,
		values: { regulationEnabled: boolean; collectiveArrangement: CollectiveArrangementFormValues },
	) => {
		const input = values.regulationEnabled
			? collectiveArrangementInput(values.collectiveArrangement)
			: null;
		return input && collectiveArrangementRefusals(input).some((refused) => refused.field === field)
			? messages[field]
			: undefined;
	};

	return (
		<div className="space-y-4">
			<form.Field name="collectiveArrangement.enabled">
				{(field) => (
					<div className="flex items-center justify-between gap-4">
						<div className="space-y-0.5">
							<Label htmlFor="work-policy-collective-arrangement">
								{t(
									"settings.workPolicies.collectiveArrangement.title",
									"Collective arrangement (§ 12 ArbZG)",
								)}
							</Label>
							<p className="text-xs text-muted-foreground">
								{t(
									"settings.workPolicies.collectiveArrangement.description",
									"A collective agreement, or a works agreement based on one, with fewer free Sundays or another replacement rule for public holidays. It covers only employees on this policy and applies from the version's effective date.",
								)}
							</p>
						</div>
						<Switch
							id="work-policy-collective-arrangement"
							checked={field.state.value}
							onCheckedChange={field.handleChange}
						/>
					</div>
				)}
			</form.Field>

			{enabled ? (
				<div className="space-y-4 rounded-lg border p-4">
					<form.Field
						name="collectiveArrangement.reference"
						validators={{
							onSubmit: ({ fieldApi }) => submitError("reference", fieldApi.form.state.values),
						}}
					>
						{(field) => {
							const error = field.state.meta.errors[0];
							return (
								<div className="space-y-2">
									<Label htmlFor="work-policy-arrangement-reference">
										{t(
											"settings.workPolicies.collectiveArrangement.reference",
											"Agreement reference",
										)}
									</Label>
									<Input
										id="work-policy-arrangement-reference"
										name="collectiveArrangementReference"
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
										onBlur={field.handleBlur}
										maxLength={MAX_ARRANGEMENT_REFERENCE_LENGTH}
										placeholder={t(
											"settings.workPolicies.collectiveArrangement.referencePlaceholder",
											"e.g. collective agreement and section",
										)}
										aria-invalid={error ? true : undefined}
										aria-describedby={error ? "work-policy-arrangement-reference-error" : undefined}
									/>
									<FieldError id="work-policy-arrangement-reference-error">{error}</FieldError>
								</div>
							);
						}}
					</form.Field>

					<div className="grid gap-4 sm:grid-cols-2">
						<form.Field
							name="collectiveArrangement.sector"
							validators={{
								onSubmit: ({ fieldApi }) => submitError("sector", fieldApi.form.state.values),
							}}
						>
							{(field) => {
								const error = field.state.meta.errors[0];
								return (
									<div className="space-y-2">
										<Label htmlFor="work-policy-arrangement-sector">
											{t("settings.workPolicies.collectiveArrangement.sector", "Sector")}
										</Label>
										<Select
											value={field.state.value || null}
											onValueChange={(value) =>
												field.handleChange((value ?? "") as typeof field.state.value)
											}
										>
											<SelectTrigger
												id="work-policy-arrangement-sector"
												className="w-full"
												aria-invalid={error ? true : undefined}
												aria-describedby={
													error ? "work-policy-arrangement-sector-error" : undefined
												}
											>
												<SelectValue
													placeholder={t(
														"settings.workPolicies.collectiveArrangement.sectorPlaceholder",
														"Choose a sector",
													)}
												/>
											</SelectTrigger>
											<SelectContent>
												<SelectItem value="public_order">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.publicOrder",
														"Public order, courts and authorities, defence (from 10)",
													)}
												</SelectItem>
												<SelectItem value="hospital_care">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.hospitalCare",
														"Hospitals, treatment and care (from 10)",
													)}
												</SelectItem>
												<SelectItem value="hospitality_household">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.hospitality",
														"Restaurants, catering, accommodation, households (from 10)",
													)}
												</SelectItem>
												<SelectItem value="transport">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.transport",
														"Transport operators, perishable goods (from 10)",
													)}
												</SelectItem>
												<SelectItem value="broadcasting">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.broadcasting",
														"Broadcasting (from 8)",
													)}
												</SelectItem>
												<SelectItem value="theatre">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.theatre",
														"Theatres (from 8)",
													)}
												</SelectItem>
												<SelectItem value="orchestra">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.orchestra",
														"Orchestras (from 8)",
													)}
												</SelectItem>
												<SelectItem value="shows">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.shows",
														"Shows and fairground entertainment (from 8)",
													)}
												</SelectItem>
												<SelectItem value="cinema">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.cinema",
														"Cinemas (from 6)",
													)}
												</SelectItem>
												<SelectItem value="animal_husbandry">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.animalHusbandry",
														"Animal husbandry (from 6)",
													)}
												</SelectItem>
												<SelectItem value="other">
													{t(
														"settings.workPolicies.collectiveArrangement.sectors.other",
														"Other sector (15, holiday rule only)",
													)}
												</SelectItem>
											</SelectContent>
										</Select>
										<FieldError id="work-policy-arrangement-sector-error">{error}</FieldError>
									</div>
								);
							}}
						</form.Field>

						<form.Field
							name="collectiveArrangement.minFreeSundays"
							validators={{
								onSubmit: ({ fieldApi }) =>
									submitError("minFreeSundays", fieldApi.form.state.values),
							}}
						>
							{(field) => {
								const error = field.state.meta.errors[0];
								return (
									<div className="space-y-2">
										<Label htmlFor="work-policy-arrangement-minimum">
											{t(
												"settings.workPolicies.collectiveArrangement.minFreeSundays",
												"Agreed free Sundays",
											)}
										</Label>
										<div className="flex items-center gap-2">
											<Input
												id="work-policy-arrangement-minimum"
												name="collectiveArrangementMinFreeSundays"
												inputMode="numeric"
												type="number"
												min={floor}
												max={MAX_AGREED_FREE_SUNDAYS}
												value={field.state.value ?? ""}
												onChange={(event) =>
													field.handleChange(parseWholeNumber(event.target.value))
												}
												onBlur={field.handleBlur}
												aria-invalid={error ? true : undefined}
												aria-describedby={
													error ? "work-policy-arrangement-minimum-error" : undefined
												}
												className="w-24 tabular-nums"
											/>
											<span className="text-sm text-muted-foreground">
												{t(
													"settings.workPolicies.collectiveArrangement.perYear",
													"per calendar year",
												)}
											</span>
										</div>
										<FieldError id="work-policy-arrangement-minimum-error">{error}</FieldError>
									</div>
								);
							}}
						</form.Field>
					</div>

					<div className="space-y-2">
						<Label id="work-policy-arrangement-holiday-rule-label">
							{t(
								"settings.workPolicies.collectiveArrangement.holidayRule",
								"Replacement rest day after a worked public holiday (Monday–Saturday)",
							)}
						</Label>
						<form.Field name="collectiveArrangement.holidayRule">
							{(field) => (
								<RadioGroup
									aria-labelledby="work-policy-arrangement-holiday-rule-label"
									value={field.state.value}
									onValueChange={(value) =>
										field.handleChange(value as CollectiveArrangementHolidayRule)
									}
									className="grid gap-3 sm:grid-cols-3"
								>
									<HolidayRuleOption
										value="statutory"
										label={t(
											"settings.workPolicies.collectiveArrangement.holidayRules.statutory",
											"Statutory window",
										)}
										description={t(
											"settings.workPolicies.collectiveArrangement.holidayRules.statutoryDescription",
											"Within eight weeks",
										)}
									/>
									<HolidayRuleOption
										value="own_window"
										label={t(
											"settings.workPolicies.collectiveArrangement.holidayRules.ownWindow",
											"Own window",
										)}
										description={t(
											"settings.workPolicies.collectiveArrangement.holidayRules.ownWindowDescription",
											"Within the agreed days",
										)}
									/>
									<HolidayRuleOption
										value="none"
										label={t(
											"settings.workPolicies.collectiveArrangement.holidayRules.none",
											"No replacement day",
										)}
										description={t(
											"settings.workPolicies.collectiveArrangement.holidayRules.noneDescription",
											"Worked Sundays still need one",
										)}
									/>
								</RadioGroup>
							)}
						</form.Field>
					</div>

					{holidayRule === "own_window" ? (
						<form.Field
							name="collectiveArrangement.holidayWindowDays"
							validators={{
								onSubmit: ({ fieldApi }) =>
									submitError("holidayWindowDays", fieldApi.form.state.values),
							}}
						>
							{(field) => {
								const error = field.state.meta.errors[0];
								return (
									<div className="space-y-2">
										<Label htmlFor="work-policy-arrangement-window">
											{t(
												"settings.workPolicies.collectiveArrangement.holidayWindowDays",
												"Window in days",
											)}
										</Label>
										<Input
											id="work-policy-arrangement-window"
											name="collectiveArrangementHolidayWindowDays"
											inputMode="numeric"
											type="number"
											min={MIN_HOLIDAY_WINDOW_DAYS}
											max={MAX_HOLIDAY_WINDOW_DAYS}
											value={field.state.value ?? ""}
											onChange={(event) => field.handleChange(parseWholeNumber(event.target.value))}
											onBlur={field.handleBlur}
											aria-invalid={error ? true : undefined}
											aria-describedby={error ? "work-policy-arrangement-window-error" : undefined}
											className="w-24 tabular-nums"
										/>
										<p className="text-xs text-muted-foreground">
											{t(
												"settings.workPolicies.collectiveArrangement.holidayWindowHint",
												"Calendar days, the worked holiday included, before or after it. The statutory window is 56.",
											)}
										</p>
										<FieldError id="work-policy-arrangement-window-error">{error}</FieldError>
									</div>
								);
							}}
						</form.Field>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
	return children ? (
		<p id={id} role="alert" className="text-sm text-destructive">
			{children}
		</p>
	) : null;
}

function HolidayRuleOption({
	value,
	label,
	description,
}: {
	value: CollectiveArrangementHolidayRule;
	label: string;
	description: string;
}) {
	const id = `work-policy-arrangement-holiday-${value}`;
	return (
		<label
			htmlFor={id}
			className="flex items-center gap-3 rounded-lg border p-3 cursor-pointer has-data-checked:border-primary"
		>
			<RadioGroupItem id={id} value={value} />
			<div className="space-y-0.5">
				<span className="text-sm font-medium">{label}</span>
				<p className="text-xs text-muted-foreground">{description}</p>
			</div>
		</label>
	);
}
