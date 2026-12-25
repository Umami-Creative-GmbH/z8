"use client";

import {
	IconAlertTriangle,
	IconCalendarStats,
	IconInfoCircle,
	IconLoader2,
	IconScale,
	IconSchool,
	IconUserShield,
} from "@tabler/icons-react";
import {
	type FormAsyncValidateOrFn,
	type FormValidateOrFn,
	type ReactFormExtendedApi,
	useForm,
} from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTolgee, useTranslate } from "@tolgee/react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
	getStatutorySettingsAction,
	updateStatutoryPreferencesAction,
} from "@/app/[locale]/(app)/settings/contracts/statutory-actions";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { useFormattingLocale } from "@/hooks/use-formatting-locale";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import {
	ARBZG_DEVIATION_MAX_WEEKS,
	ARBZG_DEVIATION_MIN_WEEKS,
	ARBZG_DEVIATION_REFERENCE_MAX_LENGTH,
	type ArbzgAveragingDeviation,
	isArbzgDeviationWindowWeeks,
} from "@/lib/statutory/arbzg-deviation";
import {
	formatMinuteOfDayForPreference,
	MINUTES_PER_DAY,
	WORKING_STUDENT_DAYTIME_STEP_MINUTES,
} from "@/lib/statutory/daytime-band";
import type { StatutoryPreferenceRefusal, StatutoryPreferences } from "@/lib/statutory/preferences";
import { invalidateOrganizationStatutoryFindings } from "./statutory-review-query-keys";
import type { StatutoryBaselineView } from "@/lib/statutory/settings-overview";
import type {
	StatutoryDomain,
	StatutoryThresholdKey,
	StatutoryThresholdUnit,
} from "@/lib/statutory/threshold-catalog";
import type { TimeFormat } from "@/lib/user-preferences/time-format";

type Translate = ReturnType<typeof useTranslate>["t"];

const PREFERENCE_REFUSALS = {
	statutory_percent_out_of_range: [
		"settings.contracts.statutory.preferences.percentRange",
		"Enter whole percentages from 1 to 100.",
	],
	statutory_warning_not_below_critical: [
		"settings.contracts.statutory.preferences.warningBelowCritical",
		"The warning percentage must be below the critical percentage.",
	],
	statutory_daytime_band_out_of_range: [
		"settings.contracts.statutory.preferences.daytimeBandRange",
		"Choose whole quarter hours from 00:00 to 24:00.",
	],
	statutory_daytime_band_start_not_before_end: [
		"settings.contracts.statutory.preferences.daytimeBandOrder",
		"The daytime band must start before it ends.",
	],
	statutory_arbzg_deviation_reference_invalid: [
		"settings.contracts.statutory.preferences.arbzgDeviationReferenceRequired",
		"Name the collective or works agreement and its enabling clause.",
	],
	statutory_arbzg_deviation_weeks_out_of_range: [
		"settings.contracts.statutory.preferences.arbzgDeviationWeeksRange",
		"Enter whole weeks from 1 to 52.",
	],
} satisfies RefusalMessages<StatutoryPreferenceRefusal>;

/** Quarter hours from 00:00 to 24:00. */
const QUARTER_HOURS = Array.from(
	{ length: MINUTES_PER_DAY / WORKING_STUDENT_DAYTIME_STEP_MINUTES + 1 },
	(_, index) => index * WORKING_STUDENT_DAYTIME_STEP_MINUTES,
);
const BAND_STARTS = QUARTER_HOURS.slice(0, -1);
const BAND_ENDS = QUARTER_HOURS.slice(1);

function domainLabel(domain: StatutoryDomain, t: Translate): string {
	switch (domain) {
		case "minijob":
			return t("settings.contracts.statutory.domain.minijob", "Minijob (§ 8 SGB IV)");
		case "short_term":
			return t("settings.contracts.statutory.domain.shortTerm", "Short-term employment");
		case "working_student":
			return t("settings.contracts.statutory.domain.workingStudent", "Working students");
		case "on_call":
			return t("settings.contracts.statutory.domain.onCall", "On-call work (§ 12 TzBfG)");
		case "youth_protection":
			return t(
				"settings.contracts.statutory.domain.youthProtection",
				"Youth protection (JArbSchG)",
			);
		case "apprenticeship":
			return t("settings.contracts.statutory.domain.apprenticeship", "Apprentices (BBiG)");
		case "maternity_protection":
			return t(
				"settings.contracts.statutory.domain.maternityProtection",
				"Maternity protection (MuSchG)",
			);
		case "sunday_holiday_rest":
			return t(
				"settings.contracts.statutory.domain.sundayHolidayRest",
				"Sunday and holiday rest (§ 11 ArbZG)",
			);
		case "arbzg_working_time":
			return t(
				"settings.contracts.statutory.domain.arbzgWorkingTime",
				"Working-time average (§ 3 ArbZG)",
			);
	}
}

function thresholdLabel(key: StatutoryThresholdKey, t: Translate): string {
	switch (key) {
		case "de_minijob_monthly_limit_cents":
			return t("settings.contracts.statutory.key.minijobMonthlyLimit", "Monthly earnings limit");
		case "de_minijob_max_unforeseeable_months_per_12m":
			return t(
				"settings.contracts.statutory.key.minijobUnforeseeableMonths",
				"Unforeseeable exceedance months per 12 months",
			);
		case "de_minijob_unforeseeable_multiplier":
			return t(
				"settings.contracts.statutory.key.minijobUnforeseeableMultiplier",
				"Maximum earnings in an exceedance month",
			);
		case "de_short_term_max_work_days_per_year":
			return t("settings.contracts.statutory.key.shortTermDays", "Working days per calendar year");
		case "de_short_term_agricultural_work_days":
			return t(
				"settings.contracts.statutory.key.agriculturalWorkDays",
				"Agricultural working-day limit",
			);
		case "de_short_term_agricultural_weeks":
			return t(
				"settings.contracts.statutory.key.agriculturalWeeks",
				"Agricultural single-stint duration",
			);
		case "de_short_term_agricultural_calendar_days":
			return t(
				"settings.contracts.statutory.key.agriculturalCalendarDays",
				"Agricultural combined duration",
			);
		case "de_short_term_max_months_per_year":
			return t("settings.contracts.statutory.key.shortTermMonths", "Months per calendar year");
		case "de_working_student_weekly_minutes":
			return t(
				"settings.contracts.statutory.key.workingStudentWeekly",
				"Weekly hours during lecture periods",
			);
		case "de_working_student_max_over_20h_weeks_per_12m":
			return t(
				"settings.contracts.statutory.key.workingStudentWeeks",
				"Weeks above 20 hours per 12 months",
			);
		case "de_working_student_max_over_20h_days_per_12m":
			return t(
				"settings.contracts.statutory.key.workingStudentDays",
				"Days above 20 hours per 12 months",
			);
		case "de_on_call_notice_full_days":
			return t("settings.contracts.statutory.key.onCallNotice", "Full days of call-in notice");
		case "de_on_call_min_call_minutes":
			return t("settings.contracts.statutory.key.onCallMinCall", "Minimum call duration");
		case "de_on_call_default_weekly_minutes":
			return t(
				"settings.contracts.statutory.key.onCallDefaultWeekly",
				"Weekly hours when none are agreed",
			);
		case "de_on_call_min_band_plus_pct":
			return t(
				"settings.contracts.statutory.key.onCallMinBand",
				"Extra call-off above an agreed minimum",
			);
		case "de_on_call_max_band_minus_pct":
			return t(
				"settings.contracts.statutory.key.onCallMaxBand",
				"Reduced call-off below an agreed maximum",
			);
		case "de_jarbschg_max_daily_minutes":
			return t("settings.contracts.statutory.key.youthDaily", "Daily working time");
		case "de_jarbschg_max_daily_compensatory_minutes":
			return t(
				"settings.contracts.statutory.key.youthDailyCompensatory",
				"Daily working time with compensation in the week",
			);
		case "de_jarbschg_max_weekly_minutes":
			return t("settings.contracts.statutory.key.youthWeekly", "Weekly working time");
		case "de_jarbschg_max_days_per_week":
			return t("settings.contracts.statutory.key.youthDays", "Working days per week");
		case "de_jarbschg_min_rest_minutes":
			return t("settings.contracts.statutory.key.youthRest", "Minimum daily rest");
		case "de_jarbschg_break_after_270_minutes":
			return t(
				"settings.contracts.statutory.key.youthBreak270",
				"Break for more than 4.5 up to 6 hours of work",
			);
		case "de_jarbschg_break_after_360_minutes":
			return t(
				"settings.contracts.statutory.key.youthBreak360",
				"Break for more than 6 hours of work",
			);
		case "de_jarbschg_min_break_segment_minutes":
			return t("settings.contracts.statutory.key.youthBreakSegment", "Shortest counted break");
		case "de_jarbschg_max_uninterrupted_minutes":
			return t(
				"settings.contracts.statutory.key.youthUninterrupted",
				"Longest work without a break",
			);
		case "de_jarbschg_night_start":
			return t("settings.contracts.statutory.key.youthNightStart", "Night rest starts");
		case "de_jarbschg_night_end":
			return t("settings.contracts.statutory.key.youthNightEnd", "Night rest ends");
		case "de_muschg_max_daily_minutes":
			return t("settings.contracts.statutory.key.maternityDaily", "Daily working time");
		case "de_muschg_max_daily_minor_minutes":
			return t(
				"settings.contracts.statutory.key.maternityDailyMinor",
				"Daily working time under 18",
			);
		case "de_muschg_max_14_day_minutes":
			return t(
				"settings.contracts.statutory.key.maternity14Days",
				"Working time in 14 consecutive days",
			);
		case "de_muschg_max_14_day_minor_minutes":
			return t(
				"settings.contracts.statutory.key.maternity14DaysMinor",
				"Working time in 14 consecutive days under 18",
			);
		case "de_muschg_min_rest_minutes":
			return t("settings.contracts.statutory.key.maternityRest", "Minimum uninterrupted rest");
		case "de_muschg_night_start":
			return t("settings.contracts.statutory.key.maternityNightStart", "No work from");
		case "de_muschg_evening_exception_end":
			return t(
				"settings.contracts.statutory.key.maternityEveningExceptionEnd",
				"Latest end of work with the evening exception",
			);
		case "de_muschg_night_end":
			return t("settings.contracts.statutory.key.maternityNightEnd", "No work until");
		case "de_arbzg_break_after_360_minutes":
			return t(
				"settings.contracts.statutory.key.maternityBreak360",
				"Break assumed in planned shifts of more than 6 up to 9 hours of work",
			);
		case "de_arbzg_break_after_540_minutes":
			return t(
				"settings.contracts.statutory.key.maternityBreak540",
				"Break assumed in planned shifts of more than 9 hours of work",
			);
		case "de_arbzg_min_free_sundays_per_year":
			return t(
				"settings.contracts.statutory.key.arbzgFreeSundays",
				"Free Sundays per calendar year",
			);
		case "de_arbzg_sunday_replacement_window_days":
			return t(
				"settings.contracts.statutory.key.arbzgSundayReplacementWindow",
				"Replacement rest day window after a worked Sunday",
			);
		case "de_arbzg_holiday_replacement_window_days":
			return t(
				"settings.contracts.statutory.key.arbzgHolidayReplacementWindow",
				"Replacement rest day window after a worked public holiday",
			);
		case "de_arbzg_min_daily_rest_minutes":
			return t(
				"settings.contracts.statutory.key.arbzgDailyRest",
				"Daily rest directly before or after a replacement rest day",
			);
		case "de_arbzg_average_daily_minutes":
			return t(
				"settings.contracts.statutory.key.arbzgAverageDaily",
				"Average working time per Werktag",
			);
		case "de_arbzg_average_window_weeks":
			return t("settings.contracts.statutory.key.arbzgAverageWindow", "Averaging window");
		case "de_arbzg_night_worker_window_weeks":
			return t(
				"settings.contracts.statutory.key.arbzgNightWorkerWindow",
				"Averaging window for night workers",
			);
	}
}

function formatValue(
	row: { value: number; unit: StatutoryThresholdUnit; currency: string | null },
	t: Translate,
	locale: string,
	timeFormat: TimeFormat,
	numberFormat: Intl.NumberFormat,
): string {
	const number = (value: number) => numberFormat.format(value);
	switch (row.unit) {
		case "cents":
			return new Intl.NumberFormat(locale, {
				style: "currency",
				currency: row.currency ?? "EUR",
			}).format(row.value / 100);
		case "minutes":
			return t("settings.contracts.statutory.value.hours", "{hours} h", {
				hours: number(row.value / 60),
			});
		case "days":
			return t(
				"settings.contracts.statutory.value.days",
				"{count, plural, one {# day} other {# days}}",
				{ count: row.value },
			);
		case "weeks":
			return t(
				"settings.contracts.statutory.value.weeks",
				"{count, plural, one {# week} other {# weeks}}",
				{ count: row.value },
			);
		case "months":
			return t(
				"settings.contracts.statutory.value.months",
				"{count, plural, one {# month} other {# months}}",
				{ count: row.value },
			);
		case "percent":
			return t("settings.contracts.statutory.value.percent", "{value} %", {
				value: number(row.value),
			});
		case "multiplier":
			return t("settings.contracts.statutory.value.multiplier", "{value}× the monthly limit", {
				value: number(row.value),
			});
		case "minute_of_day":
			return formatMinuteOfDayForPreference(row.value, timeFormat, locale);
	}
}

function BaselinesCard({
	baselines,
	locale,
}: {
	baselines: readonly StatutoryBaselineView[];
	locale: string;
}) {
	const { t } = useTranslate();
	const timeFormat = useTimeFormat();
	const [showHistory, setShowHistory] = useState(false);
	const numberFormat = useMemo(
		() => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }),
		[locale],
	);
	const visible = baselines.filter((row) => showHistory || row.status !== "past");
	const formatDate = (date: string) => formatPlainDate(parsePlainDate(date), locale, "dateMedium");

	return (
		<Card>
			<CardHeader>
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="space-y-1.5">
						<CardTitle className="flex items-center gap-2">
							<IconScale className="size-5 text-primary" aria-hidden="true" />
							{t("settings.contracts.statutory.baselinesTitle", "German statutory baselines")}
						</CardTitle>
						<CardDescription>
							{t(
								"settings.contracts.statutory.baselinesDescription",
								"Z8 maintains these limits and their effective dates. Each day is judged against the values in force on that day; organizations cannot change them.",
							)}
						</CardDescription>
					</div>
					<div className="flex items-center gap-2">
						<Checkbox
							id="statutory-show-history"
							checked={showHistory}
							onCheckedChange={(checked) => setShowHistory(checked === true)}
						/>
						<Label htmlFor="statutory-show-history" className="text-xs">
							{t("settings.contracts.statutory.showHistory", "Show earlier values")}
						</Label>
					</div>
				</div>
			</CardHeader>
			<CardContent>
				<div className="overflow-x-auto">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>{t("settings.contracts.statutory.column.area", "Area")}</TableHead>
								<TableHead>{t("settings.contracts.statutory.column.limit", "Limit")}</TableHead>
								<TableHead className="text-right">
									{t("settings.contracts.statutory.column.value", "Value")}
								</TableHead>
								<TableHead>
									{t("settings.contracts.statutory.column.effective", "In force")}
								</TableHead>
								<TableHead>
									{t("settings.contracts.statutory.column.legalReference", "Legal basis")}
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{visible.map((row) => (
								<TableRow key={`${row.key}:${row.effectiveFromDate}`}>
									<TableCell className="whitespace-normal text-muted-foreground text-xs">
										{domainLabel(row.domain, t)}
									</TableCell>
									<TableCell className="min-w-48 whitespace-normal font-medium">
										{thresholdLabel(row.key, t)}
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{formatValue(row, t, locale, timeFormat, numberFormat)}
									</TableCell>
									<TableCell className="whitespace-nowrap text-xs tabular-nums">
										<div className="flex flex-wrap items-center gap-2">
											<span>
												{row.effectiveUntilDate
													? t("settings.contracts.statutory.effectiveRange", "{from} – {until}", {
															from: formatDate(row.effectiveFromDate),
															until: formatDate(
																parsePlainDate(row.effectiveUntilDate)
																	.subtract({ days: 1 })
																	.toString(),
															),
														})
													: t("settings.contracts.statutory.effectiveFrom", "From {from}", {
															from: formatDate(row.effectiveFromDate),
														})}
											</span>
											{row.status === "current" && (
												<Badge variant="secondary">
													{t("settings.contracts.statutory.status.current", "Current")}
												</Badge>
											)}
											{row.status === "upcoming" && (
												<Badge variant="outline" className="border-primary/40 text-primary">
													{t("settings.contracts.statutory.status.upcoming", "Upcoming")}
												</Badge>
											)}
										</div>
									</TableCell>
									<TableCell className="text-muted-foreground text-xs">
										{row.legalReference}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			</CardContent>
		</Card>
	);
}

interface PreferencesFormValues {
	warningThresholdPercent: number;
	criticalThresholdPercent: number;
	blockJarbschgShiftPublish: boolean;
	applyJarbschgToMinorContractors: boolean;
	workingStudentDaytimeStartMinute: number;
	workingStudentDaytimeEndMinute: number;
	/** The § 7 ArbZG deviation (#2130), flat for the form; saved as one value or null. */
	arbzgDeviationEnabled: boolean;
	arbzgDeviationAgreementReference: string;
	arbzgDeviationStandardWindowWeeks: number;
	arbzgDeviationNightWorkerWindowWeeks: number;
}

/** The statutory baseline in effect today; NaN (an empty field) when none is. */
function effectiveBaselineValue(
	baselines: readonly StatutoryBaselineView[],
	key: StatutoryThresholdKey,
): number {
	return (
		baselines.find((baseline) => baseline.key === key && baseline.status === "current")?.value ??
		Number.NaN
	);
}

/** The effective statutory windows (§ 3, § 6 Abs. 2 ArbZG) prefill a new deviation. */
function preferencesFormValuesOf(
	preferences: StatutoryPreferences,
	baselines: readonly StatutoryBaselineView[],
): PreferencesFormValues {
	const deviation = preferences.arbzgDeviation;
	return {
		warningThresholdPercent: preferences.warningThresholdPercent,
		criticalThresholdPercent: preferences.criticalThresholdPercent,
		blockJarbschgShiftPublish: preferences.blockJarbschgShiftPublish,
		applyJarbschgToMinorContractors: preferences.applyJarbschgToMinorContractors,
		workingStudentDaytimeStartMinute: preferences.workingStudentDaytimeStartMinute,
		workingStudentDaytimeEndMinute: preferences.workingStudentDaytimeEndMinute,
		arbzgDeviationEnabled: deviation !== null,
		arbzgDeviationAgreementReference: deviation?.agreementReference ?? "",
		arbzgDeviationStandardWindowWeeks:
			deviation?.standardWindowWeeks ??
			effectiveBaselineValue(baselines, "de_arbzg_average_window_weeks"),
		arbzgDeviationNightWorkerWindowWeeks:
			deviation?.nightWorkerWindowWeeks ??
			effectiveBaselineValue(baselines, "de_arbzg_night_worker_window_weeks"),
	};
}

function preferencesOf(value: PreferencesFormValues): StatutoryPreferences {
	const {
		arbzgDeviationEnabled,
		arbzgDeviationAgreementReference,
		arbzgDeviationStandardWindowWeeks,
		arbzgDeviationNightWorkerWindowWeeks,
		...rest
	} = value;
	const arbzgDeviation: ArbzgAveragingDeviation | null = arbzgDeviationEnabled
		? {
				agreementReference: arbzgDeviationAgreementReference.trim(),
				standardWindowWeeks: arbzgDeviationStandardWindowWeeks,
				nightWorkerWindowWeeks: arbzgDeviationNightWorkerWindowWeeks,
			}
		: null;
	return { ...rest, arbzgDeviation };
}

type PreferencesForm = ReactFormExtendedApi<
	PreferencesFormValues,
	FormValidateOrFn<PreferencesFormValues> | undefined,
	FormValidateOrFn<PreferencesFormValues> | undefined,
	FormAsyncValidateOrFn<PreferencesFormValues> | undefined,
	FormValidateOrFn<PreferencesFormValues> | undefined,
	FormAsyncValidateOrFn<PreferencesFormValues> | undefined,
	FormValidateOrFn<PreferencesFormValues> | undefined,
	FormAsyncValidateOrFn<PreferencesFormValues> | undefined,
	FormValidateOrFn<PreferencesFormValues> | undefined,
	FormAsyncValidateOrFn<PreferencesFormValues> | undefined,
	FormAsyncValidateOrFn<PreferencesFormValues> | undefined,
	unknown
>;

function useSavePreferencesMutation(organizationId: string) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();

	const saveMutation = useMutation({
		mutationFn: async (value: PreferencesFormValues) => {
			const result = await updateStatutoryPreferencesAction(preferencesOf(value));
			if (!result.success) {
				throw new Error(actionErrorMessage(t, result, PREFERENCE_REFUSALS));
			}
			return result.data;
		},
		onSuccess: () => {
			toast.success(t("settings.contracts.statutory.preferences.saved", "Warning settings saved"));
			void queryClient.invalidateQueries({
				queryKey: ["contracts", "statutory", organizationId],
			});
			// The tiers, the publish block, the daytime band and the § 7 deviation change findings and
			// warnings: the views that show them judge anew.
			void invalidateOrganizationStatutoryFindings(queryClient, organizationId);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: t(
							"settings.contracts.statutory.preferences.saveFailed",
							"Could not save the settings.",
						),
			);
		},
	});

	return saveMutation;
}

function JarbschgPreferenceFields({ form }: { form: PreferencesForm }) {
	const { t } = useTranslate();

	return (
		<>
			<form.Field name="blockJarbschgShiftPublish">
				{(field) => (
					<div className="flex items-start justify-between gap-4 rounded-lg border p-4">
						<div className="space-y-1">
							<Label htmlFor="statutory-block-jarbschg" className="font-medium leading-snug">
								{t(
									"settings.contracts.statutory.preferences.blockJarbschg",
									"Block publishing shifts that break youth protection limits",
								)}
							</Label>
							<p className="text-muted-foreground text-sm">
								{t(
									"settings.contracts.statutory.preferences.blockJarbschgHelp",
									"Shifts for employees under 18 cannot be published while they break a JArbSchG limit, unless a statutory exception is acknowledged. Recorded working time is never blocked.",
								)}
							</p>
						</div>
						<Switch
							id="statutory-block-jarbschg"
							checked={field.state.value}
							onCheckedChange={(checked) => field.handleChange(checked)}
						/>
					</div>
				)}
			</form.Field>

			<form.Field name="applyJarbschgToMinorContractors">
				{(field) => (
					<div className="flex items-start justify-between gap-4 rounded-lg border p-4">
						<div className="space-y-1">
							<Label
								htmlFor="statutory-jarbschg-minor-contractors"
								className="flex items-center gap-2 font-medium leading-snug"
							>
								<IconUserShield className="size-4 shrink-0 text-primary" aria-hidden="true" />
								{t(
									"settings.contracts.statutory.preferences.minorContractors",
									"Apply youth protection (JArbSchG) to minor contractors",
								)}
							</Label>
							<p className="text-muted-foreground text-sm">
								{t(
									"settings.contracts.statutory.preferences.minorContractorsHelp",
									"JArbSchG also covers minors whose services resemble an employee's work (§ 1 Abs. 1 Nr. 3 JArbSchG). Off: each engagement of an External Contractor under 18 is flagged in Reviews & Conflicts so you can check whether it does. On: their working time is judged like an employee's under 18 in Scheduling, Staffing, the publish block and recorded working time.",
								)}
							</p>
						</div>
						<Switch
							id="statutory-jarbschg-minor-contractors"
							checked={field.state.value}
							onCheckedChange={(checked) => field.handleChange(checked)}
						/>
					</div>
				)}
			</form.Field>
		</>
	);
}

function DaytimeBandFieldset({ form }: { form: PreferencesForm }) {
	const { t } = useTranslate();
	const timeFormat = useTimeFormat();
	const locale = useFormattingLocale();

	const bandOrderError = (startMinute: number, endMinute: number) =>
		startMinute < endMinute
			? undefined
			: t(
					"settings.contracts.statutory.preferences.daytimeBandOrder",
					"The daytime band must start before it ends.",
				);

	return (
		<fieldset className="space-y-4 rounded-lg border p-4">
			<legend className="sr-only">
				{t("settings.contracts.statutory.preferences.daytimeBand", "Working-student daytime band")}
			</legend>
			<div className="space-y-1">
				<p className="flex items-center gap-2 font-medium text-sm" aria-hidden="true">
					<IconSchool className="size-4 text-primary" />
					{t(
						"settings.contracts.statutory.preferences.daytimeBand",
						"Working-student daytime band",
					)}
				</p>
				<p className="text-muted-foreground text-sm">
					{t(
						"settings.contracts.statutory.preferences.daytimeBandHelp",
						"Weekday work inside this band during lecture periods counts against the 20-hour rule for working students (§ 6 Abs. 1 Nr. 3 SGB V). Evening and night work outside it, weekends and lecture-free periods do not count.",
					)}
				</p>
				<p className="text-muted-foreground text-sm">
					{t(
						"settings.contracts.statutory.preferences.daytimeBandInsurer",
						"The law names no hours. Use the band your health insurer and payroll advisor accept.",
					)}
				</p>
			</div>
			<div className="grid gap-4 @2xl/main:grid-cols-2">
				<form.Field
					name="workingStudentDaytimeStartMinute"
					validators={{
						// Changing either end re-judges the pair, so a fixed band clears the error.
						onChange: ({ value, fieldApi }) =>
							bandOrderError(value, fieldApi.form.getFieldValue("workingStudentDaytimeEndMinute")),
						onChangeListenTo: ["workingStudentDaytimeEndMinute"],
						onSubmit: ({ value, fieldApi }) =>
							bandOrderError(value, fieldApi.form.getFieldValue("workingStudentDaytimeEndMinute")),
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field)}>
								{t("settings.contracts.statutory.preferences.daytimeStart", "Counts from")}
							</TFormLabel>
							<Select
								value={field.state.value}
								onValueChange={(value) => value !== null && field.handleChange(value)}
							>
								<TFormControl hasError={fieldHasError(field)}>
									<SelectTrigger className="w-28 tabular-nums">
										<SelectValue />
									</SelectTrigger>
								</TFormControl>
								<SelectContent>
									{BAND_STARTS.map((minute) => (
										<SelectItem key={minute} value={minute} className="tabular-nums">
											{formatMinuteOfDayForPreference(minute, timeFormat, locale)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<TFormMessage>{field.state.meta.errors[0]}</TFormMessage>
						</TFormItem>
					)}
				</form.Field>
				<form.Field name="workingStudentDaytimeEndMinute">
					{(field) => (
						<TFormItem>
							<TFormLabel>
								{t("settings.contracts.statutory.preferences.daytimeEnd", "Counts until")}
							</TFormLabel>
							<Select
								value={field.state.value}
								onValueChange={(value) => value !== null && field.handleChange(value)}
							>
								<TFormControl>
									<SelectTrigger className="w-28 tabular-nums">
										<SelectValue />
									</SelectTrigger>
								</TFormControl>
								<SelectContent>
									{BAND_ENDS.map((minute) => (
										<SelectItem key={minute} value={minute} className="tabular-nums">
											{formatMinuteOfDayForPreference(minute, timeFormat, locale)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</TFormItem>
					)}
				</form.Field>
			</div>
		</fieldset>
	);
}

function ArbzgDeviationFieldset({ form }: { form: PreferencesForm }) {
	const { t } = useTranslate();

	const weeksError = (value: number) =>
		isArbzgDeviationWindowWeeks(value)
			? undefined
			: t(
					"settings.contracts.statutory.preferences.arbzgDeviationWeeksRange",
					"Enter whole weeks from 1 to 52.",
				);
	const referenceError = (value: string) =>
		value.trim().length > 0
			? undefined
			: t(
					"settings.contracts.statutory.preferences.arbzgDeviationReferenceRequired",
					"Name the collective or works agreement and its enabling clause.",
				);
	// Only an applied deviation is judged; a switched-off one is not saved.
	const isApplied = () => form.getFieldValue("arbzgDeviationEnabled");

	const weeksField = (
		name: "arbzgDeviationStandardWindowWeeks" | "arbzgDeviationNightWorkerWindowWeeks",
		label: string,
		help: string,
	) => (
		<form.Field
			name={name}
			validators={{
				onChange: ({ value }) => (isApplied() ? weeksError(value) : undefined),
				onSubmit: ({ value }) => (isApplied() ? weeksError(value) : undefined),
			}}
		>
			{(field) => (
				<TFormItem>
					<TFormLabel hasError={fieldHasError(field)}>{label}</TFormLabel>
					<div className="flex items-center gap-2">
						<TFormControl hasError={fieldHasError(field)}>
							<Input
								type="number"
								inputMode="numeric"
								min={ARBZG_DEVIATION_MIN_WEEKS}
								max={ARBZG_DEVIATION_MAX_WEEKS}
								step={1}
								className="w-28 tabular-nums"
								name={field.name}
								value={Number.isNaN(field.state.value) ? "" : field.state.value}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.valueAsNumber)}
							/>
						</TFormControl>
						<span className="text-muted-foreground text-sm" aria-hidden="true">
							{t("settings.contracts.statutory.preferences.arbzgDeviationWeeksUnit", "weeks")}
						</span>
					</div>
					<TFormDescription>{help}</TFormDescription>
					<TFormMessage>{field.state.meta.errors[0]}</TFormMessage>
				</TFormItem>
			)}
		</form.Field>
	);

	return (
		<fieldset className="space-y-4 rounded-lg border p-4">
			<legend className="sr-only">
				{t(
					"settings.contracts.statutory.preferences.arbzgDeviation",
					"Apply a collective or works agreement (§ 7 ArbZG)",
				)}
			</legend>
			<form.Field name="arbzgDeviationEnabled">
				{(field) => (
					<div className="flex items-start justify-between gap-4">
						<div className="space-y-1">
							<Label
								htmlFor="statutory-arbzg-deviation"
								className="flex items-center gap-2 font-medium leading-snug"
							>
								<IconCalendarStats className="size-4 shrink-0 text-primary" aria-hidden="true" />
								{t(
									"settings.contracts.statutory.preferences.arbzgDeviation",
									"Apply a collective or works agreement (§ 7 ArbZG)",
								)}
							</Label>
							<p className="text-muted-foreground text-sm">
								{t(
									"settings.contracts.statutory.preferences.arbzgDeviationHelp",
									"By law, working time averages 8 hours per working day over 24 weeks, or 4 weeks for night workers. A collective agreement, or a works agreement it permits, may set other periods. They then judge every week in Reviews & Conflicts, and each finding names the agreement.",
								)}
							</p>
						</div>
						<Switch
							id="statutory-arbzg-deviation"
							checked={field.state.value}
							onCheckedChange={(checked) => field.handleChange(checked)}
						/>
					</div>
				)}
			</form.Field>
			<form.Subscribe selector={(state) => state.values.arbzgDeviationEnabled}>
				{(enabled) =>
					enabled ? (
						<div className="space-y-4">
							<form.Field
								name="arbzgDeviationAgreementReference"
								validators={{
									onChange: ({ value }) => (isApplied() ? referenceError(value) : undefined),
									onSubmit: ({ value }) => (isApplied() ? referenceError(value) : undefined),
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel hasError={fieldHasError(field)}>
											{t(
												"settings.contracts.statutory.preferences.arbzgDeviationReference",
												"Agreement and enabling clause",
											)}
										</TFormLabel>
										<TFormControl hasError={fieldHasError(field)}>
											<Input
												name={field.name}
												maxLength={ARBZG_DEVIATION_REFERENCE_MAX_LENGTH}
												autoComplete="off"
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(event) => field.handleChange(event.target.value)}
											/>
										</TFormControl>
										<TFormDescription>
											{t(
												"settings.contracts.statutory.preferences.arbzgDeviationReferenceHelp",
												"For example: Collective agreement for the metal industry NRW, § 3 No. 2.",
											)}
										</TFormDescription>
										<TFormMessage>{field.state.meta.errors[0]}</TFormMessage>
									</TFormItem>
								)}
							</form.Field>
							<div className="grid gap-4 @2xl/main:grid-cols-2">
								{weeksField(
									"arbzgDeviationStandardWindowWeeks",
									t(
										"settings.contracts.statutory.preferences.arbzgDeviationStandard",
										"Averaging window",
									),
									t(
										"settings.contracts.statutory.preferences.arbzgDeviationStandardHelp",
										"Also judges night workers whose window holds no night work.",
									),
								)}
								{weeksField(
									"arbzgDeviationNightWorkerWindowWeeks",
									t(
										"settings.contracts.statutory.preferences.arbzgDeviationNightWorker",
										"Night workers",
									),
									t(
										"settings.contracts.statutory.preferences.arbzgDeviationNightWorkerHelp",
										"Night workers whose window holds night work.",
									),
								)}
							</div>
						</div>
					) : null
				}
			</form.Subscribe>
		</fieldset>
	);
}

function PreferencesCard({
	organizationId,
	initial,
}: {
	organizationId: string;
	initial: PreferencesFormValues;
}) {
	const { t } = useTranslate();
	const saveMutation = useSavePreferencesMutation(organizationId);

	const form = useForm({
		defaultValues: initial,
		onSubmit: async ({ value }) => {
			await saveMutation.mutateAsync(value);
		},
	});

	const percentError = (value: number) =>
		Number.isInteger(value) && value >= 1 && value <= 100
			? undefined
			: t(
					"settings.contracts.statutory.preferences.percentRange",
					"Enter whole percentages from 1 to 100.",
				);

	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle>
					{t("settings.contracts.statutory.preferences.title", "Statutory warning settings")}
				</CardTitle>
				<CardDescription>
					{t(
						"settings.contracts.statutory.preferences.description",
						"Decide when planners and HR are warned before a statutory limit is reached. Warnings never block clocking in or out.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					noValidate
					aria-busy={saveMutation.isPending}
					className="space-y-6"
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						void form.handleSubmit();
					}}
				>
					<div className="grid gap-4 @2xl/main:grid-cols-2">
						<form.Field
							name="warningThresholdPercent"
							validators={{
								onChange: ({ value }) => percentError(value),
								onChangeListenTo: ["criticalThresholdPercent"],
								onSubmit: ({ value, fieldApi }) =>
									percentError(value) ??
									(value >= fieldApi.form.getFieldValue("criticalThresholdPercent")
										? t(
												"settings.contracts.statutory.preferences.warningBelowCritical",
												"The warning percentage must be below the critical percentage.",
											)
										: undefined),
							}}
						>
							{(field) => (
								<TFormItem>
									<TFormLabel hasError={fieldHasError(field)}>
										{t("settings.contracts.statutory.preferences.warning", "Warning at")}
									</TFormLabel>
									<div className="flex items-center gap-2">
										<TFormControl hasError={fieldHasError(field)}>
											<Input
												type="number"
												inputMode="numeric"
												min={1}
												max={100}
												step={1}
												className="w-28 tabular-nums"
												name={field.name}
												value={Number.isNaN(field.state.value) ? "" : field.state.value}
												onBlur={field.handleBlur}
												onChange={(event) => field.handleChange(event.target.valueAsNumber)}
											/>
										</TFormControl>
										<span className="text-muted-foreground text-sm" aria-hidden="true">
											%
										</span>
									</div>
									<TFormDescription>
										{t(
											"settings.contracts.statutory.preferences.warningHelp",
											"Share of a statutory limit that raises a warning.",
										)}
									</TFormDescription>
									<TFormMessage>{field.state.meta.errors[0]}</TFormMessage>
								</TFormItem>
							)}
						</form.Field>
						<form.Field
							name="criticalThresholdPercent"
							validators={{
								onChange: ({ value }) => percentError(value),
								onSubmit: ({ value }) => percentError(value),
							}}
						>
							{(field) => (
								<TFormItem>
									<TFormLabel hasError={fieldHasError(field)}>
										{t("settings.contracts.statutory.preferences.critical", "Critical at")}
									</TFormLabel>
									<div className="flex items-center gap-2">
										<TFormControl hasError={fieldHasError(field)}>
											<Input
												type="number"
												inputMode="numeric"
												min={1}
												max={100}
												step={1}
												className="w-28 tabular-nums"
												name={field.name}
												value={Number.isNaN(field.state.value) ? "" : field.state.value}
												onBlur={field.handleBlur}
												onChange={(event) => field.handleChange(event.target.valueAsNumber)}
											/>
										</TFormControl>
										<span className="text-muted-foreground text-sm" aria-hidden="true">
											%
										</span>
									</div>
									<TFormDescription>
										{t(
											"settings.contracts.statutory.preferences.criticalHelp",
											"Share of a statutory limit that raises an urgent warning.",
										)}
									</TFormDescription>
									<TFormMessage>{field.state.meta.errors[0]}</TFormMessage>
								</TFormItem>
							)}
						</form.Field>
					</div>

					<JarbschgPreferenceFields form={form} />

					<DaytimeBandFieldset form={form} />

					<ArbzgDeviationFieldset form={form} />

					<div className="flex justify-end">
						<form.Subscribe selector={(state) => state.isDirty}>
							{(isDirty) => (
								<Button type="submit" disabled={!isDirty || saveMutation.isPending}>
									{saveMutation.isPending && (
										<IconLoader2
											className="size-4 animate-spin motion-reduce:animate-none"
											aria-hidden="true"
										/>
									)}
									{t("settings.contracts.statutory.preferences.save", "Save warning settings")}
								</Button>
							)}
						</form.Subscribe>
					</div>
				</form>
			</CardContent>
		</Card>
	);
}

export interface ContractsStatutoryTabProps {
	organizationId: string;
}

export function ContractsStatutoryTab({ organizationId }: ContractsStatutoryTabProps) {
	const { t } = useTranslate();
	const tolgee = useTolgee(["language"]);
	const locale = tolgee.getLanguage() ?? "en";

	const overviewQuery = useQuery({
		queryKey: ["contracts", "statutory", organizationId],
		queryFn: async () => {
			const result = await getStatutorySettingsAction();
			if (!result.success) throw new Error(actionErrorMessage(t, result));
			return result.data;
		},
		staleTime: 60 * 1000,
	});

	if (overviewQuery.isLoading) {
		return (
			<p className="text-muted-foreground text-sm" role="status">
				{t("common.loading", "Loading…")}
			</p>
		);
	}

	if (overviewQuery.isError || !overviewQuery.data) {
		return (
			<Alert variant="destructive">
				<IconAlertTriangle className="size-4" aria-hidden="true" />
				<AlertDescription>
					{t(
						"settings.contracts.statutory.loadFailed",
						"Could not load the statutory baselines. Try again.",
					)}
				</AlertDescription>
			</Alert>
		);
	}

	const { baselines, preferences } = overviewQuery.data;
	const initialPreferences = preferencesFormValuesOf(preferences, baselines);

	return (
		<div className="space-y-6">
			<PreferencesCard
				// Remount after a save so the form starts from the stored values.
				key={JSON.stringify(initialPreferences)}
				organizationId={organizationId}
				initial={initialPreferences}
			/>
			{baselines.length === 0 ? (
				<div className="flex items-center gap-2 rounded-lg border border-dashed p-6 text-muted-foreground text-sm">
					<IconInfoCircle className="size-4" aria-hidden="true" />
					{t("settings.contracts.statutory.empty", "No statutory baselines are available.")}
				</div>
			) : (
				<BaselinesCard baselines={baselines} locale={locale} />
			)}
		</div>
	);
}
