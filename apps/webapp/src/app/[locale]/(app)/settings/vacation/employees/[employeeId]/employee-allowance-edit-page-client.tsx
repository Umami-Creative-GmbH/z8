"use client";

import {
	IconAlertTriangle,
	IconDeviceFloppy,
	IconLoader2,
} from "@tabler/icons-react";
import { useForm, useStore } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { use, useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { AdditionalLeaveStat } from "@/components/absences/additional-leave-stat";
import { HistoricalVacationUsageCard } from "@/components/absences/historical-vacation-usage-card";
import { PreviouslyTakenVacationExplanation } from "@/components/absences/previously-taken-vacation-explanation";
import {
	OverdrawnVacationBadge,
	VacationAllowanceExplanation,
} from "@/components/absences/vacation-allowance-explanation";
import { VacationLeaveReviewCard } from "@/components/absences/vacation-leave-review-card";
import { VacationPolicyConfigurationMessage } from "@/components/absences/vacation-policy-configuration-message";
import { useViewRefresh } from "@/components/providers/view-refresh-provider";
import { SettingsLoadError } from "@/components/settings/settings-load-error";
import { EmployeeIncapacityReviewsCard } from "@/components/settings/vacation/employee-incapacity-reviews";
import { EmployeeLeaveNoticesCard } from "@/components/settings/vacation/employee-leave-notices";
import { SevereDisabilityStatusCard } from "@/components/settings/vacation/severe-disability-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingRegion } from "@/components/ui/loading-region";
import { PageHeader } from "@/components/ui/page-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { UserAvatar } from "@/components/user-avatar";
import { useDisplayContext } from "@/hooks/use-display-context";
import type { StatutoryFloor } from "@/lib/absences/prorated-allowance";
import { explainCustomAllowanceBelowStatutoryFloor } from "@/lib/absences/prorated-allowance-explanation";
import { isTotalsOnly } from "@/lib/absences/severe-disability/balance-view";
import type { VacationBalance } from "@/lib/absences/types";
import { instantFromDate, parseInstant } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import type { ActionFailure, Translate } from "@/lib/organization-action/action-error-message";
import { useRouter } from "@/navigation";
import {
	type EmployeeAdjustmentSummary,
	type EmployeeVacationBalanceView,
	getEmployeeAdjustmentSummary,
	getEmployeeAllowance,
	getEmployeeVacationBalance,
} from "../../actions";
import {
	getVacationPolicies as getAssignmentPolicies,
	getEmployeePolicyAssignment,
} from "../../assignment-actions";
import { saveEmployeeAllowanceAction } from "../../employee-allowance-actions";
import { SaveRefusedAlert, UnconfirmedSaveAlert } from "./allowance-save-alerts";

const defaultValues = {
	policyId: "__default__",
	customAnnualDays: "",
	customCarryoverDays: "",
	adjustmentDays: "",
	adjustmentReason: "",
};

const DEFAULT_POLICY_VALUE = "__default__";

/** Added days, in the theme's success token; the sign carries the meaning on its own. */
const POSITIVE_DAYS_CLASS = "text-success";

type EmployeeAllowanceView = {
	user: { name: string; email: string; image: string | null };
	team: { name: string } | null;
	position: string | null;
	role: string;
	vacationAllowances: Array<{
		customAnnualDays: string | null;
		customCarryoverDays: string | null;
	}>;
	managers?: Array<{
		id: string;
		isPrimary: boolean;
		manager: { user: { name: string } };
	}>;
};

type VacationPolicyOption = {
	id: string;
	name: string;
	defaultAnnualDays: string;
	isActive: boolean;
	isCompanyDefault?: boolean;
};

type EmployeePolicyAssignment = {
	policyId: string;
	policy?: { name: string } | null;
};

type AllowanceSave = Parameters<typeof saveEmployeeAllowanceAction>[0];

/** Failures that say the save changed nothing; after any other one it may have gone through. */
const DEFINITE_REFUSALS = new Set<string | undefined>([
	"ValidationError",
	"AuthenticationError",
	"AuthorizationError",
	"NotFoundError",
]);

function useEmployeeAllowanceEditor(employeeId: string) {
	const { t } = useTranslate();
	const router = useRouter();
	const [loading, setLoading] = useState(false);
	const [employee, setEmployee] = useState<EmployeeAllowanceView | null>(null);
	const [policies, setPolicies] = useState<VacationPolicyOption[]>([]);
	const [currentAssignment, setCurrentAssignment] =
		useState<EmployeePolicyAssignment | null>(null);
	// A failed read of the employee, policies or balance; shown only while nothing is loaded yet.
	const [loadFailed, setLoadFailed] = useState(false);
	// The balance and its year come from the server, in the organization's timezone (#1111).
	const [balanceView, setBalanceView] =
		useState<EmployeeVacationBalanceView | null>(null);
	const currentYear = balanceView?.year ?? null;
	const [loadedAdjustments, setLoadedAdjustments] = useState<{
		employeeId: string;
		year: number;
		summary: EmployeeAdjustmentSummary;
	} | null>(null);
	// Null until this employee's and year's has loaded, which is not the same as no adjustments.
	const adjustmentSummary =
		loadedAdjustments?.employeeId === employeeId && loadedAdjustments.year === currentYear
			? loadedAdjustments.summary
			: null;
	const [refusal, setRefusal] = useState<ActionFailure | null>(null);
	// The form shows refused entries, changed or not: a background load leaves them alone.
	const keepsRefused = useRef(false);
	// The exact payload sent, kept until its outcome is known: a retry resends it unchanged.
	const pendingSave = useRef<AllowanceSave | null>(null);
	const sending = useRef(false);
	// Only the latest load shows its results.
	const loadGeneration = useRef(0);
	const [unconfirmed, setUnconfirmed] = useState(false);
	// One id per adjustment draft, so a resent save never records the adjustment twice.
	const adjustmentId = useRef<string | null>(null);
	const form = useForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			if (currentYear === null || pendingSave.current) return;
			// Entered before the year changed under it: an adjustment needs its year's history.
			if (value.adjustmentDays && !adjustmentSummary) {
				toast.error(adjustmentHistoryUnavailableText(t));
				return;
			}

			const policyId = value.policyId === DEFAULT_POLICY_VALUE ? null : value.policyId;
			const save: AllowanceSave = { employeeId, year: currentYear };
			if (policyId !== (currentAssignment?.policyId ?? null)) save.policy = { policyId };
			if (value.customAnnualDays || value.customCarryoverDays)
				save.customAllowance = {
					annualDays: value.customAnnualDays || undefined,
					carryoverDays: value.customCarryoverDays || undefined,
				};
			if (value.adjustmentDays && value.adjustmentReason) {
				if (adjustmentId.current === null) adjustmentId.current = crypto.randomUUID();
				save.adjustment = {
					id: adjustmentId.current,
					days: value.adjustmentDays,
					reason: value.adjustmentReason,
				};
			}
			await send(save);
		},
	});

	/** Fills the form with stored values; the adjustment draft ends here, and its id with it. */
	const showStored = useCallback(
		(stored: Pick<typeof defaultValues, "policyId" | "customAnnualDays" | "customCarryoverDays">) => {
			adjustmentId.current = null;
			form.reset(
				{ ...stored, adjustmentDays: "", adjustmentReason: "" },
				{ keepDefaultValues: true },
			);
		},
		[form],
	);

	const send = async (save: AllowanceSave) => {
		if (sending.current) return;
		sending.current = true;
		const isRetry = pendingSave.current !== null;
		pendingSave.current = save;
		// Drops every load under way: it read the values from before this save.
		loadGeneration.current += 1;
		keepsRefused.current = false;
		setLoading(true);
		setRefusal(null);
		const result = await saveEmployeeAllowanceAction(save).catch(() => null);
		sending.current = false;
		setLoading(false);
		if (!result || (!result.success && !DEFINITE_REFUSALS.has(result.code))) {
			setUnconfirmed(true);
			return;
		}
		if (!result.success) {
			setRefusal(result);
			// A refused retry says nothing about the original save: that one stays unconfirmed.
			if (isRetry) return;
			pendingSave.current = null;
			keepsRefused.current = true;
			return;
		}
		pendingSave.current = null;
		setUnconfirmed(false);
		showStored(form.state.values);
		toast.success(
			t(
				"settings.vacation.employees.detail.updateSuccess",
				"Employee allowance updated successfully",
			),
		);
		// Saved, but below the statutory floor after the write: the save says so itself,
		// without the floor, and nothing further is read (#2137). Null when it could not tell.
		if (result.data.belowStatutoryMinimum === true)
			toast.warning(
				t(
					"common.vacationAllowance.savedBelowMinimum",
					"The saved custom allowance is below the statutory minimum; the balance applies the minimum.",
				),
			);
		router.push("/settings/vacation/employees");
	};

	const runLoadData = useCallback(
		async (background = false) => {
			// Until the outcome is known the view stays as it was when the save was sent.
			if (pendingSave.current) return;
			const generation = ++loadGeneration.current;
			setLoadFailed(false);
			try {
			const balanceResult = await getEmployeeVacationBalance(employeeId);
			if (generation !== loadGeneration.current) return;
			if (!balanceResult.success) {
				setLoadFailed(true);
				return;
			}
			const { year } = balanceResult.data;

			const [
				empResult,
				policiesResult,
				assignmentResult,
				adjustmentSummaryResult,
			] = await Promise.all([
				getEmployeeAllowance({ employeeId, year }),
				getAssignmentPolicies(),
				getEmployeePolicyAssignment(employeeId),
				getEmployeeAdjustmentSummary({ employeeId, year }),
			]);
			if (generation !== loadGeneration.current) return;

			setBalanceView(balanceResult.data);
			if (!empResult.success || !empResult.data) setLoadFailed(true);
			if (empResult.success && empResult.data) {
				setEmployee(empResult.data as EmployeeAllowanceView);
				const untouched = !keepsRefused.current && !form.store.state.isDirty;
				if (!background || untouched) {
					// A refusal speaks of the entries this replaces.
					keepsRefused.current = false;
					setRefusal(null);
					const allowance = empResult.data.vacationAllowances[0];
					const policyId = assignmentResult.success
						? assignmentResult.data?.policyId || DEFAULT_POLICY_VALUE
						: DEFAULT_POLICY_VALUE;
					showStored({
						policyId,
						customAnnualDays: allowance?.customAnnualDays || "",
						customCarryoverDays: allowance?.customCarryoverDays || "",
					});
				}
			}

			if (policiesResult.success && policiesResult.data) {
				setPolicies(
					policiesResult.data.filter(
						(policy) => policy.isActive,
					) as VacationPolicyOption[],
				);
			}
			if (assignmentResult.success) {
				setCurrentAssignment(
					assignmentResult.data as EmployeePolicyAssignment | null,
				);
			}
			// A failed refresh keeps the history on screen; a first or repeated visit starts without one.
			if (adjustmentSummaryResult.success)
				setLoadedAdjustments({ employeeId, year, summary: adjustmentSummaryResult.data });
			else if (!background) setLoadedAdjustments(null);
			} catch {
				if (generation === loadGeneration.current) setLoadFailed(true);
			}
		},
		[employeeId, form, showStored],
	);
	useViewRefresh(() => runLoadData(true));
	useEffect(() => {
		let active = true;
		queueMicrotask(() => {
			if (active) void runLoadData();
		});
		return () => {
			active = false;
			loadGeneration.current += 1;
		};
	}, [runLoadData]);

	return {
		loadFailed,
		retry: () => runLoadData(),
		reload: () => runLoadData(true),
		adjustmentSummary,
		balanceView,
		currentAssignment,
		currentYear,
		employee,
		form,
		loading,
		policies,
		refusal,
		unconfirmed,
		resend: () => {
			if (pendingSave.current) void send(pendingSave.current);
		},
	};
}

type EmployeeAllowanceEditorState = ReturnType<
	typeof useEmployeeAllowanceEditor
>;
type EmployeeAllowanceFormApi = EmployeeAllowanceEditorState["form"];

export function EmployeeAllowanceEditPageClient({
	params,
	organizationId,
}: {
	params: Promise<{ employeeId: string }>;
	organizationId: string;
}) {
	const { employeeId } = use(params);
	// A new key starts the editor over: no draft, payload or id survives, and it loads as at first.
	const [draft, setDraft] = useState(0);
	return (
		<EmployeeAllowanceEditor
			key={draft}
			employeeId={employeeId}
			organizationId={organizationId}
			onDiscard={() => setDraft((current) => current + 1)}
		/>
	);
}

function EmployeeAllowanceEditor({
	employeeId,
	organizationId,
	onDiscard,
}: {
	employeeId: string;
	organizationId: string;
	onDiscard: () => void;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const {
		adjustmentSummary,
		balanceView,
		currentAssignment,
		currentYear,
		employee,
		form,
		loading,
		policies,
		loadFailed,
		refusal,
		resend,
		retry,
		reload,
		unconfirmed,
	} = useEmployeeAllowanceEditor(employeeId);
	const locked = loading || unconfirmed;
	const historicalAdminOrganizationId = organizationId;
	const pageTitle = t(
		"settings.vacation.employees.edit.title",
		"Edit Vacation Allowance",
	);

	if (!employee || currentYear === null) {
		if (loadFailed) {
			return (
				<div className="page-standard space-y-6">
					<PageHeader title={pageTitle} />
					<div className="max-w-xl">
						<SettingsLoadError
							message={t(
								"settings.vacation.employees.detail.errors.loadFailed",
								"The employee's vacation allowance could not be loaded.",
							)}
							onRetry={() => void retry()}
						/>
					</div>
					<Button
						type="button"
						variant="outline"
						onClick={() => router.push("/settings/vacation/employees")}
					>
						{t(
							"settings.vacation.employees.detail.backToAllowances",
							"Back to employee allowances",
						)}
					</Button>
				</div>
			);
		}
		return (
			<LoadingRegion
				className="page-standard flex-1 space-y-6"
				label={{
					labelKey: "common.loadingRegions.employeeVacationAllowance",
					labelDefault: "Loading employee vacation allowance",
				}}
			>
				<div className="space-y-2">
					<Skeleton aria-hidden="true" className="h-8 w-64 max-w-full" />
					<Skeleton aria-hidden="true" className="h-4 w-96 max-w-full" />
				</div>
				<div className="grid gap-4 @5xl/main:grid-cols-3">
					<Skeleton aria-hidden="true" className="h-72 w-full" />
					<Skeleton aria-hidden="true" className="h-96 w-full @5xl/main:col-span-2" />
				</div>
			</LoadingRegion>
		);
	}

	const defaultDays = balanceView?.policy?.defaultAnnualDays ?? "—";
	// Use the same balance and effective employee policy as the employee's Absences page.
	const balance = balanceView?.balance ?? null;

	return (
		<div className="page-standard space-y-6">
			<PageHeader
				title={pageTitle}
				description={t(
					"settings.vacation.employees.edit.description",
					"Configure custom vacation allowance for {name}",
					{ name: employee.user.name },
				)}
			/>

			<div className="grid items-start gap-4 @5xl/main:grid-cols-3">
				<EmployeeInformationCard employee={employee} employeeId={employeeId} />

				<Card className="min-w-0 @5xl/main:col-span-2">
					<CardHeader>
						<CardTitle>
							{t(
								"settings.vacation.employees.detail.allowanceForYear",
								"Vacation Allowance for {year}",
								{ year: currentYear },
							)}
						</CardTitle>
						{balance && (
							<CardDescription>
								{/* The vacation balance: what is left after approved and pending vacation. */}
								{t(
									"settings.vacation.employees.detail.currentBalance",
									"Current balance: {total} days available",
									{ total: balance.remainingDays },
								)}
							</CardDescription>
						)}
					</CardHeader>
					<CardContent>
						<EmployeeAllowanceBalance
							balanceView={balanceView}
							adjustmentSummary={adjustmentSummary}
							year={currentYear}
						/>

						<PreviouslyTakenVacationExplanation
							days={balance?.previouslyTakenDays}
							className="mb-4 text-sm text-muted-foreground"
						/>
						{adjustmentSummary ? (
							<ManualAdjustmentHistory
								adjustments={adjustmentSummary.manualAdjustments}
								year={currentYear}
							/>
						) : (
							<AdjustmentHistoryUnavailable onReload={unconfirmed ? undefined : reload} />
						)}

						<form
							action={() => {
								void form.handleSubmit();
							}}
							className="space-y-6"
						>
							<fieldset disabled={locked} className="min-w-0 space-y-6">
								<AllowanceSettingsFields
									form={form}
									policies={policies}
									currentAssignment={currentAssignment}
									defaultDays={defaultDays}
									balanceView={balanceView}
									disabled={locked}
								/>

								<Separator />

								{/* Without the history, an adjustment already recorded could be entered again. */}
								<fieldset disabled={!adjustmentSummary} className="min-w-0">
									<ManualAdjustmentFields form={form} />
								</fieldset>
							</fieldset>

							{refusal && !unconfirmed && <SaveRefusedAlert failure={refusal} />}
							{unconfirmed && (
								<UnconfirmedSaveAlert
									retryRefusal={refusal}
									isRetrying={loading}
									onRetry={resend}
									onDiscard={onDiscard}
								/>
							)}

							<div className="flex flex-wrap justify-end gap-2">
								<Button
									type="button"
									variant="outline"
									onClick={() => router.push("/settings/vacation/employees")}
									disabled={locked}
								>
									{t("settings.vacation.employees.detail.cancel", "Cancel")}
								</Button>
								<Button type="submit" disabled={locked}>
									{loading ? (
										<IconLoader2
											aria-hidden="true"
											className="mr-2 size-4 animate-spin"
										/>
									) : (
										<IconDeviceFloppy aria-hidden="true" className="mr-2 size-4" />
									)}
									{t(
										"settings.vacation.employees.detail.saveChanges",
										"Save Changes",
									)}
								</Button>
							</div>
						</form>
					</CardContent>
				</Card>
				<div className="min-w-0 empty:hidden @5xl/main:col-span-3">
					<VacationLeaveReviewCard employeeId={employeeId} onDecided={reload} />
				</div>
				{historicalAdminOrganizationId && (
					// Supporting history below the allowance it explains.
					<div className="min-w-0 @5xl/main:col-span-3">
						<HistoricalVacationUsageCard
							organizationId={historicalAdminOrganizationId}
							employeeId={employeeId}
							initialYear={currentYear}
							onSaved={reload}
						/>
					</div>
				)}
				<div className="min-w-0 @5xl/main:col-span-3">
					<EmployeeLeaveNoticesCard employeeId={employeeId} />
				</div>
				<div className="min-w-0 empty:hidden @5xl/main:col-span-3">
					<EmployeeIncapacityReviewsCard employeeId={employeeId} onRecorded={reload} />
				</div>
				{/* Only holders of the severe disability permission see it (#2138); hidden otherwise. */}
				<div className="min-w-0 empty:hidden @5xl/main:col-span-3">
					<SevereDisabilityStatusCard employeeId={employeeId} onChanged={reload} />
				</div>
			</div>
		</div>
	);
}

function EmployeeAllowanceBalance({
	balanceView,
	adjustmentSummary,
	year,
}: {
	balanceView: EmployeeVacationBalanceView | null;
	adjustmentSummary: EmployeeAdjustmentSummary | null;
	year: number;
}) {
	const balance = balanceView?.balance;
	if (!balance) {
		return <VacationPostingConfigurationNotice configuration={balanceView?.configuration ?? null} />;
	}
	if (isTotalsOnly(balance)) return <TotalsOnlyBalanceSummary totalDays={balance.totalDays} />;
	return (
		<>
			<AllowanceBalanceSummary
				balance={balance}
				accrualPolicy={balanceView?.accrualPolicy ?? false}
				accrued={adjustmentSummary && (adjustmentSummary.accrual ?? 0)}
				adjustments={adjustmentSummary?.manual ?? null}
			/>
			<CarryoverExpiryNotice
				balance={balance}
				timezone={balanceView?.timezone ?? "UTC"}
			/>
			<div className="-mt-4 mb-6 flex flex-wrap items-center gap-2">
				<VacationAllowanceExplanation
					allowance={balance.allowance}
					year={year}
					hrNotes
				/>
				<OverdrawnVacationBadge
					overdrawnDays={balance.overdrawnDays}
				/>
			</div>
		</>
	);
}

function AllowanceSettingsFields({
	form,
	policies,
	currentAssignment,
	defaultDays,
	balanceView,
	disabled,
}: {
	form: EmployeeAllowanceFormApi;
	policies: EmployeeAllowanceEditorState["policies"];
	currentAssignment: EmployeeAllowanceEditorState["currentAssignment"];
	defaultDays: string;
	/** The loaded balance, whose statutory floor applies while the assignment is unchanged. */
	balanceView: EmployeeVacationBalanceView | null;
	/** For the policy select, which does not follow the surrounding fieldset on its own. */
	disabled: boolean;
}) {
	const { t } = useTranslate();
	const selectedPolicyId = useStore(form.store, (state) => state.values.policyId);
	const policyChanged = selectedPolicyId !== (currentAssignment?.policyId || DEFAULT_POLICY_VALUE);
	// A totals-only view (#2139) carries no floor; its editor learns about it from the save.
	const totalsOnly = balanceView?.balance ? isTotalsOnly(balanceView.balance) : false;
	const assignedPolicyId = useId();
	const customAnnualDaysId = useId();
	const carryoverDaysId = useId();
	return (
		<>
			<form.Field name="policyId">
				{(field) => (
					<div className="max-w-md space-y-2">
						<Label htmlFor={assignedPolicyId}>
							{t(
								"settings.vacation.employees.detail.assignedPolicy",
								"Assigned Policy",
							)}
						</Label>
						<Select
							onValueChange={field.handleChange}
							value={field.state.value}
							disabled={disabled}
						>
							<SelectTrigger id={assignedPolicyId} className="w-full">
								<SelectValue
									placeholder={t(
										"settings.vacation.employees.detail.useOrganizationTeamDefault",
										"Use organization/team default",
									)}
								/>
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={DEFAULT_POLICY_VALUE}>
									{t(
										"settings.vacation.employees.detail.useDefault",
										"Use default",
									)}
								</SelectItem>
								{policies.map((policy) => (
									<SelectItem key={policy.id} value={policy.id}>
										{t(
											"settings.vacation.employees.detail.policyOptionDays",
											"{name} ({days} days)",
											{
												name: policy.name,
												days: policy.defaultAnnualDays,
											},
										)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<p className="text-sm text-muted-foreground">
							{currentAssignment
								? t(
										"settings.vacation.employees.detail.currentlyAssigned",
										"Currently assigned: {name}",
										{ name: currentAssignment.policy?.name },
									)
								: t(
										"settings.vacation.employees.detail.fallsBackToDefaultPolicy",
										"Falls back to team or organization default policy",
									)}
						</p>
					</div>
				)}
			</form.Field>

			<Separator />

			<form.Field name="customAnnualDays">
				{(field) => (
					<div className="max-w-md space-y-2">
						<Label htmlFor={customAnnualDaysId}>
							{t(
								"settings.vacation.employees.detail.customAnnualDaysOptional",
								"Custom Annual Days (Optional)",
							)}
						</Label>
						<Input
							id={customAnnualDaysId}
							type="number"
							step="0.5"
							placeholder={t(
								"settings.vacation.employees.detail.defaultDaysPlaceholder",
								"Default: {days} days",
								{
									days: defaultDays,
								},
							)}
							value={field.state.value}
							onChange={(e) => field.handleChange(e.target.value)}
							onBlur={field.handleBlur}
						/>
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.vacation.employees.detail.overrideEffectivePolicy",
								"Override the assigned policy allowance ({days} days) for this employee",
								{ days: defaultDays },
							)}
						</p>
						<CustomAllowanceFloorWarning
							customAnnualDays={field.state.value}
							floor={statutoryFloorOf(balanceView?.balance)}
							accrualPolicy={balanceView?.accrualPolicy ?? false}
							policyChanged={policyChanged}
							totalsOnly={totalsOnly}
						/>
						{field.state.meta.errors.length > 0 && (
							<p className="text-sm text-destructive">
								{field.state.meta.errors[0]}
							</p>
						)}
					</div>
				)}
			</form.Field>

			<form.Field name="customCarryoverDays">
				{(field) => (
					<div className="max-w-md space-y-2">
						<Label htmlFor={carryoverDaysId}>
							{t(
								"settings.vacation.employees.detail.carryoverDaysOptional",
								"Carryover Days (Optional)",
							)}
						</Label>
						<Input
							id={carryoverDaysId}
							type="number"
							step="0.5"
							placeholder="0"
							value={field.state.value}
							onChange={(e) => field.handleChange(e.target.value)}
							onBlur={field.handleBlur}
						/>
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.vacation.employees.detail.daysCarriedOverDescription",
								"Days carried over from previous year",
							)}
						</p>
						{field.state.meta.errors.length > 0 && (
							<p className="text-sm text-destructive">
								{field.state.meta.errors[0]}
							</p>
						)}
					</div>
				)}
			</form.Field>
		</>
	);
}

/** The balance's statutory floor (#2137); none in a totals-only balance (#2139). */
function statutoryFloorOf(
	balance: EmployeeVacationBalanceView["balance"] | undefined,
): StatutoryFloor | undefined {
	return balance && !isTotalsOnly(balance) ? balance.allowance?.statutoryFloor : undefined;
}

/**
 * A warning, not a block (#2137): the entered custom allowance is below the statutory floor,
 * which the balance applies instead. When the loaded floor does not apply or is not shown, it
 * only says the floor is checked on saving, and the save reports whether the saved allowance is
 * below it.
 */
export function CustomAllowanceFloorWarning({
	customAnnualDays,
	floor,
	accrualPolicy = false,
	policyChanged = false,
	totalsOnly = false,
}: {
	customAnnualDays: string;
	floor: StatutoryFloor | undefined;
	accrualPolicy?: boolean;
	/** HR changed the policy in the form, so the loaded floor may not apply. */
	policyChanged?: boolean;
	/** The editor reads totals only (#2139): no floor is shown, so the hint always is. */
	totalsOnly?: boolean;
}) {
	const { t } = useTranslate();
	if (totalsOnly || policyChanged) {
		if (!totalsOnly && !customAnnualDays) return null;
		return (
			<p role="status" className="text-sm text-muted-foreground">
				{t(
					"common.vacationAllowance.floorCheckedOnSave",
					"The statutory floor will be checked when you save.",
				)}
			</p>
		);
	}
	const warning = explainCustomAllowanceBelowStatutoryFloor({
		customAnnualDays,
		floor,
		accrualPolicy,
		t,
	});
	if (!warning) return null;
	return (
		<p
			role="status"
			className="flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-400"
		>
			<IconAlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
			{warning}
		</p>
	);
}

function EmployeeInformationCard({
	employee,
	employeeId,
}: {
	employee: EmployeeAllowanceView;
	employeeId: string;
}) {
	const { t } = useTranslate();
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					{t(
						"settings.vacation.employees.detail.employeeInformation",
						"Employee Information",
					)}
				</CardTitle>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="flex items-center gap-3">
					<UserAvatar
						image={employee.user.image}
						seed={employeeId}
						name={employee.user.name}
						size="lg"
						clockStatus="unknown"
					/>
					<div className="min-w-0">
						<div className="break-words font-medium">{employee.user.name}</div>
						<div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
							{employee.user.email}
						</div>
					</div>
				</div>

				<Separator />

				<div className="space-y-2">
					<div className="text-sm text-muted-foreground">
						{t("settings.vacation.employees.detail.team", "Team")}
					</div>
					<div>{employee.team?.name || "—"}</div>
				</div>
				<div className="space-y-2">
					<div className="text-sm text-muted-foreground">
						{t("settings.vacation.employees.detail.position", "Position")}
					</div>
					<div>{employee.position || "—"}</div>
				</div>
				<div className="space-y-2">
					<div className="text-sm text-muted-foreground">
						{t("settings.vacation.employees.detail.role", "Role")}
					</div>
					<Badge>{employee.role}</Badge>
				</div>

				{employee.managers && employee.managers.length > 0 && (
					<>
						<Separator />
						<div className="space-y-2">
							<div className="text-sm text-muted-foreground">
								{t("settings.vacation.employees.detail.managers", "Managers")}
							</div>
							<div className="space-y-1">
								{employee.managers.map((manager) => (
									<div key={manager.id} className="flex items-center gap-2">
										<span className="text-sm">{manager.manager.user.name}</span>
										{manager.isPrimary && (
											<Badge variant="secondary" className="text-xs">
												{t(
													"settings.vacation.employees.detail.primary",
													"Primary",
												)}
											</Badge>
										)}
									</div>
								))}
							</div>
						</div>
					</>
				)}
			</CardContent>
		</Card>
	);
}

function AllowanceBalanceSummary({
	balance,
	accrualPolicy,
	accrued,
	adjustments,
}: {
	/** The server-side balance of the year (#1111). */
	balance: VacationBalance;
	/** A monthly or biweekly policy: the balance starts at 0 and grows by accrual (#1106). */
	accrualPolicy: boolean;
	/** The accrual adjustments so far this year; null when they could not be loaded. */
	accrued: number | null;
	/** The manual adjustments of the year; null when they could not be loaded. */
	adjustments: number | null;
}) {
	const { t } = useTranslate();
	// Accrual rows can remain after a policy switched to annual, so show them whenever present.
	const showAccrued = accrualPolicy || (accrued ?? 0) !== 0;
	const showAllowance = !accrualPolicy;
	const carryover = balance.carryoverDays ?? 0;
	return (
		// Columns follow the card's width, not the viewport, so values never squeeze.
		<div className="mb-6 grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-4 rounded-lg border p-4">
			{showAllowance && (
				<div className="space-y-1">
					<div className="text-sm text-muted-foreground">
						{t("settings.vacation.employees.detail.allowance", "Allowance")}
					</div>
					{/* The custom or policy allowance, prorated in a start or exit year (#1110). */}
					<div className="text-2xl font-bold tabular-nums">{balance.allowanceDays}</div>
				</div>
			)}
			{showAccrued && (
				<div className="space-y-1">
					<div className="text-sm text-muted-foreground">
						{t(
							"settings.vacation.employees.detail.accruedToDate",
							"Accrued to Date",
						)}
					</div>
					<div className="text-2xl font-bold tabular-nums">{accrued ?? "—"}</div>
					{accrualPolicy && balance.allowance && (
						<div className="text-xs text-muted-foreground">
							{t(
								"settings.vacation.employees.detail.accruedOfAnnualDays",
								"of {days} days per year",
								{ days: balance.allowance.fullAllowance },
							)}
						</div>
					)}
				</div>
			)}
			{/* Only permission holders receive the component (#2139); managers see the totals. */}
			{balance.additionalLeave && <AdditionalLeaveStat additionalLeave={balance.additionalLeave} />}
			<div className="space-y-1">
				<div className="text-sm text-muted-foreground">
					{t("settings.vacation.employees.detail.carryover", "Carryover")}
				</div>
				<div className={`text-2xl font-bold tabular-nums ${POSITIVE_DAYS_CLASS}`}>
					+{carryover}
				</div>
			</div>
			<div className="space-y-1">
				<div className="text-sm text-muted-foreground">
					{t("settings.vacation.employees.detail.adjustments", "Adjustments")}
				</div>
				<div
					className={`text-2xl font-bold tabular-nums ${
						(adjustments ?? 0) > 0
							? POSITIVE_DAYS_CLASS
							: (adjustments ?? 0) < 0
								? "text-destructive"
								: ""
					}`}
				>
					{(adjustments ?? 0) > 0 ? "+" : ""}
					{adjustments ?? "—"}
				</div>
			</div>
			<div className="space-y-1">
				<div className="text-sm text-muted-foreground">
					{t(
						"settings.vacation.employees.detail.totalAvailable",
						"Total Available",
					)}
				</div>
				<div className="text-2xl font-bold tabular-nums">{balance.totalDays}</div>
			</div>
		</div>
	);
}

/** A balance shown as totals only (#2139): the total available, beside the remaining days above. */
function TotalsOnlyBalanceSummary({ totalDays }: { totalDays: number }) {
	const { t } = useTranslate();
	return (
		<div className="mb-6 rounded-lg border p-4">
			<div className="space-y-1">
				<div className="text-sm text-muted-foreground">
					{t("settings.vacation.employees.detail.totalAvailable", "Total Available")}
				</div>
				<div className="text-2xl font-bold tabular-nums">{totalDays}</div>
			</div>
		</div>
	);
}

function adjustmentHistoryUnavailableText(t: Translate) {
	return t(
		"settings.vacation.employees.detail.adjustmentHistoryUnavailable",
		"The adjustment history could not be loaded. You can add an adjustment once it has.",
	);
}

/** Reloading is left out while an unconfirmed save freezes the view. */
function AdjustmentHistoryUnavailable({ onReload }: { onReload?: () => Promise<void> }) {
	const { t } = useTranslate();
	const message = adjustmentHistoryUnavailableText(t);
	return (
		<div className="mb-6">
			{onReload ? (
				<SettingsLoadError
					message={message}
					retryLabel={t(
						"settings.vacation.employees.detail.adjustmentHistoryReload",
						"Reload history",
					)}
					onRetry={() => void onReload()}
				/>
			) : (
				<p className="text-sm text-muted-foreground">{message}</p>
			)}
		</div>
	);
}

/** The year's manual adjustments, newest first; accrual shares are summed above (#1106). */
function ManualAdjustmentHistory({
	adjustments,
	year,
}: {
	adjustments: EmployeeAdjustmentSummary["manualAdjustments"];
	year: number;
}) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	return (
		<div className="mb-6 space-y-2">
			<h3 className="text-sm font-medium">
				{t(
					"settings.vacation.employees.detail.adjustmentHistory",
					"Adjustment History",
				)}
			</h3>
			{adjustments.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.vacation.employees.detail.adjustmentHistoryEmpty",
						"No manual adjustments in {year}.",
						{ year },
					)}
				</p>
			) : (
				<ul className="divide-y rounded-md border">
					{adjustments.map((adjustment) => (
						<li key={adjustment.id} className="space-y-1 p-3">
							<span
								className={`text-sm font-medium tabular-nums ${
									adjustment.days > 0 ? POSITIVE_DAYS_CLASS : "text-destructive"
								}`}
							>
								{adjustment.days > 0 ? "+" : ""}
								{adjustment.days}
							</span>
							<p className="break-words text-sm">{adjustment.reason}</p>
							<p className="text-xs text-muted-foreground">
								{t(
									"settings.vacation.employees.detail.adjustmentRecordedBy",
									"By {name} on {date}",
									{
										name:
											adjustment.adjustedByName ??
											t(
												"settings.vacation.employees.detail.adjustmentUnknownUser",
												"a deleted user",
											),
										date: formatInstant(
											parseInstant(adjustment.createdAt),
											displayContext,
											"dateTimeMedium",
										),
									},
								)}
							</p>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function ManualAdjustmentFields({ form }: { form: EmployeeAllowanceFormApi }) {
	const { t } = useTranslate();
	const adjustmentDaysId = useId();
	const adjustmentReasonId = useId();
	return (
		<div className="space-y-4">
			<h3 className="text-lg font-semibold">
				{t(
					"settings.vacation.employees.detail.addManualAdjustment",
					"Add Manual Adjustment",
				)}
			</h3>
			<p className="text-sm text-muted-foreground">
				{t(
					"settings.vacation.employees.detail.addManualAdjustmentDescription",
					"Create a new adjustment entry for special circumstances (e.g., bonus days, corrections). Each adjustment is recorded in the audit log.",
				)}
			</p>

			<form.Field name="adjustmentDays">
				{(field) => (
					<div className="max-w-md space-y-2">
						<Label htmlFor={adjustmentDaysId}>
							{t(
								"settings.vacation.employees.detail.adjustmentDays",
								"Adjustment Days",
							)}
						</Label>
						<Input
							id={adjustmentDaysId}
							type="number"
							step="0.5"
							placeholder={t(
								"settings.vacation.employees.detail.adjustmentDaysPlaceholder",
								"e.g., +5 or -2",
							)}
							value={field.state.value}
							onChange={(event) => field.handleChange(event.target.value)}
							onBlur={field.handleBlur}
						/>
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.vacation.employees.detail.adjustmentDaysDescription",
								"Use positive numbers to add days, negative to subtract",
							)}
						</p>
						{field.state.meta.errors.length > 0 && (
							<p className="text-sm text-destructive">
								{field.state.meta.errors[0]}
							</p>
						)}
					</div>
				)}
			</form.Field>

			<form.Field
				name="adjustmentReason"
				validators={{
					// Days without a reason were silently skipped on save; say so beside the field.
					onSubmit: ({ value, fieldApi }) =>
						fieldApi.form.getFieldValue("adjustmentDays") && !value.trim()
							? t(
									"settings.vacation.employees.detail.errors.adjustmentReasonRequired",
									"Enter a reason to record this adjustment.",
								)
							: undefined,
				}}
			>
				{(field) => (
					<div className="space-y-2">
						<Label htmlFor={adjustmentReasonId}>
							{t(
								"settings.vacation.employees.detail.reasonForAdjustment",
								"Reason for Adjustment",
							)}
						</Label>
						<Textarea
							id={adjustmentReasonId}
							placeholder={t(
								"settings.vacation.employees.detail.adjustmentReasonPlaceholder",
								"Explain why this adjustment is being made...",
							)}
							value={field.state.value}
							onChange={(event) => field.handleChange(event.target.value)}
							onBlur={field.handleBlur}
						/>
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.vacation.employees.detail.adjustmentReasonDescription",
								"Required when making adjustments (for audit trail)",
							)}
						</p>
						{field.state.meta.errors.length > 0 && (
							<p className="text-sm text-destructive">
								{field.state.meta.errors[0]}
							</p>
						)}
					</div>
				)}
			</form.Field>
		</div>
	);
}

function CarryoverExpiryNotice({
	balance,
	timezone,
}: {
	balance: VacationBalance;
	timezone: string;
}) {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	const carryoverTimezone = balance.carryoverExpiryTimezone ?? timezone;
	if (!balance.carryoverExpiryDate) {
		return balance.carryoverDays && balance.carryoverDays > 0 ? (
			<p className="mb-6 text-sm text-muted-foreground">
				{t(
					"settings.vacation.employees.detail.carryoverNoExpiry",
					"Carryover has no expiry date.",
				)}
			</p>
		) : null;
	}
	return (
		<p className="mb-6 text-sm text-muted-foreground">
			{t(
				"settings.vacation.employees.detail.carryoverExpiry",
				"Carryover expires on {date} ({timezone}).",
				{
					date: formatPlainDate(
						instantFromDate(balance.carryoverExpiryDate)
							.toZonedDateTimeISO(carryoverTimezone)
							.toPlainDate(),
						displayContext.locale,
						"dateMedium",
					),
					timezone: carryoverTimezone,
				},
			)}
		</p>
	);
}

function VacationPostingConfigurationNotice({
	configuration,
}: {
	configuration: EmployeeVacationBalanceView["configuration"];
}) {
	const { t } = useTranslate();
	return (
		<div className="mb-6 space-y-1 text-sm text-muted-foreground">
			<VacationPolicyConfigurationMessage configuration={configuration} />
			{(configuration?.status === "missing" ||
				configuration?.status === "conflict") && (
				<p>
					{t(
						"settings.vacation.employees.detail.postingsSkipped",
						"Automatic vacation postings are skipped until the policy configuration is resolved.",
					)}
				</p>
			)}
		</div>
	);
}
