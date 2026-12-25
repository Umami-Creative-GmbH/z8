import { IconCalendar, IconCheck, IconLoader2, IconX } from "@tabler/icons-react";
import type { useTranslate } from "@tolgee/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Instant } from "@/lib/datetime/temporal-core";
import { cn } from "@/lib/utils";
import type { EmploymentHistoryEntry } from "./types";
import {
	canCancel,
	canConfirm,
	formatCurrency,
	formatDate,
	formatWeeklyHours,
	groupHistoryByEmployment,
	isCurrentConfirmed,
} from "./utils";

type Translate = ReturnType<typeof useTranslate>["t"];

export function EmploymentHistoryContext({
	entry,
	label,
	empty,
	t,
	locale = "en",
	policyNameById,
}: {
	entry?: EmploymentHistoryEntry;
	label: string;
	empty: string;
	t: Translate;
	locale?: string;
	policyNameById: Map<string, string>;
}) {
	const policyName =
		entry?.workPolicy?.name ?? (entry?.workPolicyId && policyNameById.get(entry.workPolicyId));
	return (
		<div className="rounded-lg border p-4">
			<div className="mb-2 text-sm text-muted-foreground">{label}</div>
			{entry ? (
				<div className="space-y-2">
					<div className="flex flex-wrap items-center gap-2">
						{entry.weeklyContractMinutes !== null ? (
							<Badge variant="default">
								{t("settings.employmentHistory.weeklyHoursValue", "{hours} / week", {
									hours: formatWeeklyHours(entry.weeklyContractMinutes),
								})}
							</Badge>
						) : (
							<Badge variant="outline">
								{t("settings.employmentHistory.inheritedHours", "Inherited hours")}
							</Badge>
						)}
						{entry.workModel && <Badge variant="outline">{entry.workModel}</Badge>}
						<Badge variant="secondary">{entry.contractType}</Badge>
					</div>
					<div className="flex items-center gap-2 text-xs text-muted-foreground">
						<IconCalendar className="size-3" aria-hidden="true" />
						<span>
							{t("settings.employmentHistory.effectiveDateValue", "Effective {date}", {
								date: formatDate(entry.validFrom, locale) ?? t("common.present", "Present"),
							})}
						</span>
					</div>
					{entry.contractType === "hourly" && entry.hourlyRate !== null && (
						<div className="text-sm">
							{t("settings.employmentHistory.hourlyRateValue", "{rate} / hour", {
								rate: formatCurrency(entry.hourlyRate, entry.currency, locale),
							})}
						</div>
					)}
					{policyName && (
						<div className="text-sm text-muted-foreground">
							{t("settings.employmentHistory.policyValue", "Policy: {policyName}", { policyName })}
						</div>
					)}
				</div>
			) : (
				<div className="text-sm text-muted-foreground">{empty}</div>
			)}
		</div>
	);
}

export function EmploymentHistoryTimeline({
	history,
	canManage,
	isMutating,
	now,
	onConfirm,
	onCancel,
	t,
	locale = "en",
	policyNameById,
}: {
	history: EmploymentHistoryEntry[];
	canManage: boolean;
	isMutating: boolean;
	now: Instant;
	onConfirm: (historyId: string) => void;
	onCancel: (historyId: string) => void;
	t: Translate;
	locale?: string;
	policyNameById: Map<string, string>;
}) {
	const stints = groupHistoryByEmployment(history);
	return (
		<div className="space-y-3">
			<div className="text-sm font-medium">
				{t("settings.employmentHistory.timeline", "Timeline")}
			</div>
			{history.length === 0 ? (
				<div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
					{t("settings.employmentHistory.emptyTimeline", "No contract or work-model history yet.")}
				</div>
			) : (
				<div className="space-y-3">
					{stints.map((stint) => (
						<section
							key={stint.period?.id ?? "unknown"}
							className="space-y-3"
							aria-label={stints.length > 1 ? stintLabel(stint, t, locale) : undefined}
						>
							{stints.length > 1 && (
								<div className="text-sm font-medium text-muted-foreground">
									{stintLabel(stint, t, locale)}
								</div>
							)}
							{stint.entries.map((entry) => (
								<TimelineRow
									key={entry.id}
									entry={entry}
									canManage={canManage}
									isMutating={isMutating}
									now={now}
									onConfirm={onConfirm}
									onCancel={onCancel}
									t={t}
									locale={locale}
									policyNameById={policyNameById}
								/>
							))}
							{stint.gapBefore && (
								<div className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
									{t(
										"settings.employees.offboarding.employmentGap",
										"Not employed {startDate} – {endDate}",
										{
											startDate: formatDate(stint.gapBefore.from, locale) ?? "",
											endDate: formatDate(stint.gapBefore.to, locale) ?? "",
										},
									)}
								</div>
							)}
						</section>
					))}
				</div>
			)}
		</div>
	);
}

function stintLabel(
	stint: ReturnType<typeof groupHistoryByEmployment>[number],
	t: Translate,
	locale: string,
) {
	const unknown = t("settings.employees.offboarding.unknownLegacyDate", "Date not recorded");
	return t("settings.employees.offboarding.employmentStint", "Employment {startDate} – {endDate}", {
		startDate: formatDate(stint.period?.startedAt, locale) ?? unknown,
		endDate: stint.period?.endedAt
			? (formatDate(stint.period.endedAt, locale) ?? unknown)
			: stint.period?.status === "open"
				? t("common.present", "Present")
				: unknown,
	});
}

function TimelineRow({
	entry,
	canManage,
	isMutating,
	now,
	onConfirm,
	onCancel,
	t,
	locale,
	policyNameById,
}: {
	entry: EmploymentHistoryEntry;
	canManage: boolean;
	isMutating: boolean;
	now: Instant;
	onConfirm: (historyId: string) => void;
	onCancel: (historyId: string) => void;
	t: Translate;
	locale: string;
	policyNameById: Map<string, string>;
}) {
	const current = isCurrentConfirmed(entry, now);
	const hourlyRate = formatCurrency(entry.hourlyRate, entry.currency, locale);
	const policyName =
		entry.workPolicy?.name ?? (entry.workPolicyId && policyNameById.get(entry.workPolicyId));
	return (
		<div className="rounded-lg border p-4">
			<div className="flex flex-col gap-3 @2xl/main:flex-row @2xl/main:items-start @2xl/main:justify-between">
				<div className="space-y-2">
					<div className="flex flex-wrap items-center gap-2">
						<span className={cn("font-medium", current && "text-primary")}>
							{entry.weeklyContractMinutes !== null
								? t("settings.employmentHistory.weeklyHoursValue", "{hours} / week", {
										hours: formatWeeklyHours(entry.weeklyContractMinutes),
									})
								: t("settings.employmentHistory.inheritedHours", "Inherited hours")}
						</span>
						<Badge variant={entry.reviewState === "confirmed" ? "default" : "secondary"}>
							{entry.reviewState}
						</Badge>
						{current && <Badge variant="outline">{t("common.current", "Current")}</Badge>}
					</div>
					<div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
						{entry.workModel && (
							<>
								<span>{entry.workModel}</span>
								<span aria-hidden="true">·</span>
							</>
						)}
						<span>{entry.contractType}</span>
						{hourlyRate && (
							<>
								<span aria-hidden="true">·</span>
								<span>
									{t("settings.employmentHistory.hourlyRateValue", "{rate} / hour", {
										rate: hourlyRate,
									})}
								</span>
							</>
						)}
					</div>
					<div className="text-xs text-muted-foreground">
						{formatDate(entry.validFrom, locale)} -{" "}
						{entry.validUntil
							? formatDate(entry.validUntil, locale)
							: t("common.present", "Present")}
					</div>
					<TimelineRowNotes entry={entry} policyName={policyName || null} t={t} locale={locale} />
				</div>
				{canManage && (
					<TimelineRowActions
						entry={entry}
						isMutating={isMutating}
						now={now}
						onConfirm={onConfirm}
						onCancel={onCancel}
						t={t}
					/>
				)}
			</div>
		</div>
	);
}

/** Probation, change reason and work policy of one history entry, when recorded. */
function TimelineRowNotes({
	entry,
	policyName,
	t,
	locale,
}: {
	entry: EmploymentHistoryEntry;
	policyName: string | null;
	t: Translate;
	locale: string;
}) {
	return (
		<>
			{entry.probationStartsOn && entry.probationEndsOn && (
				<div className="text-xs text-muted-foreground">
					{t("settings.employmentHistory.probationRange", "Probation {startDate} - {endDate}", {
						startDate: formatDate(entry.probationStartsOn, locale) ?? "",
						endDate: formatDate(entry.probationEndsOn, locale) ?? "",
					})}
				</div>
			)}
			{entry.changeReason && (
				<div className="text-sm text-muted-foreground">{entry.changeReason}</div>
			)}
			{policyName && (
				<div className="text-xs text-muted-foreground">
					{t("settings.employmentHistory.policyValue", "Policy: {policyName}", { policyName })}
				</div>
			)}
		</>
	);
}

function TimelineRowActions({
	entry,
	isMutating,
	now,
	onConfirm,
	onCancel,
	t,
}: {
	entry: EmploymentHistoryEntry;
	isMutating: boolean;
	now: Instant;
	onConfirm: (historyId: string) => void;
	onCancel: (historyId: string) => void;
	t: Translate;
}) {
	const confirmable = canConfirm(entry);
	const cancellable = canCancel(entry, now);
	if (!confirmable && !cancellable) return null;
	return (
		<div className="flex gap-2">
			{confirmable && (
				<Button
					size="sm"
					variant="outline"
					onClick={() => onConfirm(entry.id)}
					disabled={isMutating}
				>
					{isMutating ? (
						<IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
					) : (
						<IconCheck className="mr-2 size-4" aria-hidden="true" />
					)}
					{t("common.confirm", "Confirm")}
				</Button>
			)}
			{cancellable && (
				<Button size="sm" variant="ghost" onClick={() => onCancel(entry.id)} disabled={isMutating}>
					<IconX className="mr-2 size-4" aria-hidden="true" />
					{t("common.cancel", "Cancel")}
				</Button>
			)}
		</div>
	);
}
