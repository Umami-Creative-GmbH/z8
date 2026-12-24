import { IconEdit, IconUser } from "@tabler/icons-react";
import { PreviouslyTakenVacationExplanation } from "@/components/absences/previously-taken-vacation-explanation";
import {
	OverdrawnVacationBadge,
	VacationAllowanceExplanation,
} from "@/components/absences/vacation-allowance-explanation";
import { VacationPolicyConfigurationMessage } from "@/components/absences/vacation-policy-configuration-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/ui/page-header";
import { UserAvatar } from "@/components/user-avatar";
import { isTotalsOnly } from "@/lib/absences/severe-disability/balance-view";
import type { VacationBalanceConfiguration, VacationBalanceView } from "@/lib/absences/types";
import type { VacationAdjustmentSums } from "@/lib/absences/vacation-adjustments";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import type { getTranslate } from "@/tolgee/server";

type Translate = Awaited<ReturnType<typeof getTranslate>>;

interface EmployeeAllowance {
	customAnnualDays: string | null;
	customCarryoverDays: string | null;
}

interface EmployeeManager {
	id: string;
	isPrimary: boolean;
	manager: {
		user: {
			name: string;
		};
	};
}

interface EmployeeWithAllowance {
	id: string;
	user: {
		name: string;
		email: string;
		image: string | null;
	};
	team: { name: string } | null;
	vacationAllowances: EmployeeAllowance[];
	managers?: EmployeeManager[];
	vacationConfiguration?: VacationBalanceConfiguration | null;
	/** The policy's annual days only beside a whole balance (#2139). */
	vacationPolicy?: { name: string; defaultAnnualDays: string | null } | null;
	/**
	 * The server-side balance of the year (#1111); null when policy configuration is unavailable.
	 * Totals only unless the viewer is the employee or holds the severe disability permission (#2139).
	 */
	vacationBalance: VacationBalanceView | null;
	/** The balance's manual and accrual adjustments; null without a whole balance. */
	vacationAdjustments: VacationAdjustmentSums | null;
}

interface EmployeePolicyAssignment {
	assignmentType: string;
	employeeId: string | null;
	policy: { name: string } | null;
}

interface EmployeeAllowancesViewProps {
	currentYear: number;
	defaultDays: string;
	employees: EmployeeWithAllowance[];
	hasOrganizationPolicy: boolean;
	/** The one-time proration notice above the allowances (#1112). */
	notice?: React.ReactNode;
	policyAssignments: EmployeePolicyAssignment[];
	t: Translate;
}

export function EmployeeAllowancesView({
	currentYear,
	defaultDays,
	employees,
	hasOrganizationPolicy,
	notice,
	policyAssignments,
	t,
}: EmployeeAllowancesViewProps) {
	const employeePolicyMap = new Map<string, EmployeePolicyAssignment>();
	for (const assignment of policyAssignments) {
		if (assignment.assignmentType === "employee" && assignment.employeeId) {
			employeePolicyMap.set(assignment.employeeId, assignment);
		}
	}

	return (
		<div className="page-standard flex min-w-0 flex-1 flex-col gap-6">
			<PageHeader
				title={t("settings.vacation.employees.title", "Employee Allowances")}
				description={t(
					"settings.vacation.employees.description",
					"Configure custom vacation allowances for individual employees",
				)}
			/>

			{notice}

			<EmployeeAllowancesCard
				currentYear={currentYear}
				defaultDays={defaultDays}
				employees={employees}
				employeePolicyMap={employeePolicyMap}
				hasOrganizationPolicy={hasOrganizationPolicy}
				t={t}
			/>
		</div>
	);
}

interface EmployeeAllowancesCardProps {
	currentYear: number;
	defaultDays: string;
	employees: EmployeeWithAllowance[];
	employeePolicyMap: Map<string, EmployeePolicyAssignment>;
	hasOrganizationPolicy: boolean;
	t: Translate;
}

function EmployeeAllowancesCard({
	currentYear,
	defaultDays,
	employees,
	employeePolicyMap,
	hasOrganizationPolicy,
	t,
}: EmployeeAllowancesCardProps) {
	return (
		<Card>
			<CardHeader>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="min-w-0">
						<CardTitle>
							{t(
								"settings.vacation.employees.allowancesForYear",
								"Vacation Allowances for {year}",
								{ year: currentYear },
							)}
						</CardTitle>
						<CardDescription>
							{t(
								"settings.vacation.employees.defaultAllowanceDescription",
								"Default allowance: {days} days per year",
								{ days: defaultDays },
							)}
							{!hasOrganizationPolicy &&
								t(
									"settings.vacation.employees.noOrgPolicyConfigured",
									" (No org policy configured)",
								)}
						</CardDescription>
					</div>
					<Badge variant="secondary">
						{t("settings.vacation.employees.employeeCount", "{count} employees", {
							count: employees.length,
						})}
					</Badge>
				</div>
			</CardHeader>
			<CardContent>
				{employees.length === 0 ? (
					<EmployeeAllowancesEmptyState t={t} />
				) : (
					<EmployeeAllowancesTable
						currentYear={currentYear}
						defaultDays={defaultDays}
						employees={employees}
						employeePolicyMap={employeePolicyMap}
						t={t}
					/>
				)}
			</CardContent>
		</Card>
	);
}

function EmployeeAllowancesEmptyState({ t }: { t: Translate }) {
	return (
		<div className="rounded-lg border border-dashed p-8 text-center">
			<IconUser aria-hidden="true" className="mx-auto size-8 text-muted-foreground" />
			<h3 className="mt-3 text-base font-semibold">
				{t("settings.vacation.employees.emptyTitle", "No employees found")}
			</h3>
			<p className="mt-2 text-sm text-muted-foreground">
				{t(
					"settings.vacation.employees.emptyDescription",
					"Add employees to your organization to manage their vacation allowances.",
				)}
			</p>
		</div>
	);
}

interface EmployeeAllowancesTableProps {
	currentYear: number;
	defaultDays: string;
	employees: EmployeeWithAllowance[];
	employeePolicyMap: Map<string, EmployeePolicyAssignment>;
	t: Translate;
}

function EmployeeAllowancesTable({
	currentYear,
	defaultDays,
	employees,
	employeePolicyMap,
	t,
}: EmployeeAllowancesTableProps) {
	const columns = [
		["settings.vacation.employees.table.employee", "Employee", ""],
		["settings.vacation.employees.table.policy", "Policy", ""],
		["settings.vacation.employees.table.team", "Team", ""],
		["settings.vacation.employees.table.managers", "Managers", ""],
		["settings.vacation.employees.table.defaultDays", "Default Days", "text-right"],
		["settings.vacation.employees.table.customDays", "Custom Days", "text-right"],
		["settings.vacation.employees.table.allowance", "Allowance", "text-right"],
		["settings.vacation.employees.table.carryover", "Carryover", "text-right"],
		["settings.vacation.employees.table.adjustments", "Adjustments", "text-right"],
		["settings.vacation.employees.table.accrued", "Accrued", "text-right"],
		["settings.vacation.employees.table.totalAvailable", "Total Available", "text-right"],
		["settings.vacation.employees.table.actions", "Actions", "text-right"],
	] as const;

	return (
		<div className="rounded-md border">
			<Table mobileLayout="stacked">
				<TableHeader>
					<TableRow>
						{columns.map(([key, fallback, className]) => (
							<TableHead key={key} className={cn("whitespace-normal", className)}>
								{t(key, fallback)}
							</TableHead>
						))}
					</TableRow>
				</TableHeader>
				<TableBody>
					{employees.map((employee) => (
						<EmployeeAllowanceRow
							key={employee.id}
							currentYear={currentYear}
							defaultDays={defaultDays}
							employee={employee}
							policyAssignment={employeePolicyMap.get(employee.id)}
							t={t}
						/>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

interface EmployeeAllowanceRowProps {
	currentYear: number;
	defaultDays: string;
	employee: EmployeeWithAllowance;
	policyAssignment?: EmployeePolicyAssignment;
	t: Translate;
}

function EmployeeAllowanceRow({
	currentYear,
	defaultDays,
	employee,
	policyAssignment,
	t,
}: EmployeeAllowanceRowProps) {
	const allowance = employee.vacationAllowances[0];
	const customDays = allowance?.customAnnualDays
		? Number.parseFloat(allowance.customAnnualDays)
		: null;
	// Unavailable policy configuration never substitutes a zero-day allowance.
	const balance = employee.vacationBalance;
	const adjustments = employee.vacationAdjustments;

	return (
		<TableRow>
			<TableCell>
				<div className="flex min-w-0 items-center gap-3">
					<UserAvatar
						image={employee.user.image}
						seed={employee.id}
						name={employee.user.name}
						size="sm"
						clockStatus="unknown"
					/>
					<div className="min-w-0 max-w-56">
						<div className="truncate font-medium" title={employee.user.name}>
							{employee.user.name}
						</div>
						<div className="truncate text-xs text-muted-foreground" title={employee.user.email}>
							{employee.user.email}
						</div>
					</div>
				</div>
			</TableCell>
			<TableCell className="min-w-40 whitespace-normal">
				<EmployeeVacationPolicy employee={employee} policyAssignment={policyAssignment} t={t} />
			</TableCell>
			<TableCell className="min-w-32 whitespace-normal">{employee.team?.name || "—"}</TableCell>
			<TableCell className="min-w-32 whitespace-normal">
				<EmployeeManagers managers={employee.managers} t={t} />
			</TableCell>
			<TableCell className="text-right tabular-nums">
				<span className={`text-muted-foreground${customDays === null ? "" : " line-through"}`}>
					{employee.vacationPolicy?.defaultAnnualDays ??
						(employee.vacationConfiguration ? "—" : defaultDays)}
				</span>
			</TableCell>
			<TableCell className="text-right tabular-nums">
				{customDays !== null ? (
					<Badge variant="default">{customDays}</Badge>
				) : (
					<span className="text-muted-foreground">—</span>
				)}
			</TableCell>
			<TableCell className="text-right tabular-nums">
				{balance && !isTotalsOnly(balance) ? (
					<>
						{balance.allowanceDays}
						<VacationAllowanceExplanation
							allowance={balance.allowance}
							year={currentYear}
							hrNotes
							className="ml-auto mt-1 max-w-56 whitespace-normal text-xs"
						/>
					</>
				) : (
					<EmptyCell />
				)}
			</TableCell>
			<TableCell className="text-right tabular-nums">
				{balance?.carryoverDays ? (
					<span className={POSITIVE_DAYS_CLASS}>+{balance.carryoverDays}</span>
				) : (
					<EmptyCell />
				)}
			</TableCell>
			<TableCell className="text-right tabular-nums">
				<SignedDays days={adjustments?.manual ?? 0} />
			</TableCell>
			<TableCell className="text-right tabular-nums">
				<SignedDays days={adjustments?.accrual ?? 0} />
			</TableCell>
			<TableCell className="text-right font-semibold tabular-nums">
				{balance ? balance.totalDays : <EmptyCell />}
				<PreviouslyTakenVacationExplanation days={balance?.previouslyTakenDays} />
				{balance && balance.overdrawnDays > 0 && (
					<div className="mt-1 font-normal">
						<OverdrawnVacationBadge overdrawnDays={balance.overdrawnDays} />
					</div>
				)}
			</TableCell>
			<TableCell className="text-right">
				<Button variant="ghost" size="sm" asChild>
					<Link
						href={`/settings/vacation/employees/${employee.id}`}
						aria-label={`${t("settings.vacation.employees.actions.edit", "Edit")}: ${employee.user.name}`}
					>
						<IconEdit aria-hidden="true" className="mr-1 size-4" />
						{t("settings.vacation.employees.actions.edit", "Edit")}
					</Link>
				</Button>
			</TableCell>
		</TableRow>
	);
}

function EmployeeVacationPolicy({
	employee,
	policyAssignment,
	t,
}: Pick<EmployeeAllowanceRowProps, "employee" | "policyAssignment" | "t">) {
	const configuration = employee.vacationConfiguration;
	if (configuration?.status === "missing" || configuration?.status === "conflict") {
		return (
			<VacationPolicyConfigurationMessage
				configuration={configuration}
				className="whitespace-normal text-xs text-muted-foreground"
			/>
		);
	}
	const name = employee.vacationPolicy?.name ?? policyAssignment?.policy?.name;
	return name ? (
		<Badge variant="outline" className="shrink whitespace-normal">
			{name}
		</Badge>
	) : (
		<span className="text-muted-foreground text-sm">
			{t("settings.vacation.employees.defaultPolicy", "Default")}
		</span>
	);
}

function EmptyCell() {
	return <span className="text-muted-foreground">—</span>;
}

/**
 * Added days. There is no success token in the theme, so the green pairs a light and a dark
 * shade; the sign carries the meaning on its own.
 */
const POSITIVE_DAYS_CLASS = "text-success";

/** Days added (green, with a plus) or taken away (destructive); a dash for none. */
function SignedDays({ days }: { days: number }) {
	if (days === 0) return <EmptyCell />;
	return (
		<span className={days > 0 ? POSITIVE_DAYS_CLASS : "text-destructive"}>
			{days > 0 ? "+" : ""}
			{days}
		</span>
	);
}

function EmployeeManagers({ managers, t }: { managers?: EmployeeManager[]; t: Translate }) {
	if (!managers || managers.length === 0) {
		return <span className="text-muted-foreground">—</span>;
	}

	return (
		<div className="flex flex-col gap-1">
			{managers.map((manager) => (
				<div key={manager.id} className="flex items-center gap-1">
					<span className="text-sm">{manager.manager.user.name}</span>
					{manager.isPrimary && (
						<Badge variant="secondary" className="text-xs">
							{t("settings.vacation.employees.primaryManager", "Primary")}
						</Badge>
					)}
				</div>
			))}
		</div>
	);
}
