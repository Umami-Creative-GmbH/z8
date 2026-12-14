"use client";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useMemo } from "react";
import { useApprovalInboxText } from "@/components/approvals/use-approval-inbox-text";
import {
	presentTriageFacts,
	presentTriageReasonText,
	type StaffingShortfallFacts,
	staffingShortfallsOf,
} from "@/lib/approvals/inbox/triage-fact-presentation";
import type { ApprovalInboxTriage } from "@/lib/approvals/inbox/types";
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { Link } from "@/navigation";
/** The same complete explanation in list, detail, sprint and fast lanes. */
export function ApprovalTriageReasons({ triage }: { triage: ApprovalInboxTriage }) {
	const text = useApprovalInboxText();
	const { t } = useTranslate();
	const locale = useLocale();
	const numberFormat = useMemo(
		() => new Intl.NumberFormat(locale, { maximumFractionDigits: 9 }),
		[locale],
	);
	if (!triage.reasons?.length) return <span>{triage.explanation}</span>;
	return (
		<ul className="space-y-1 break-words text-muted-foreground text-xs leading-5">
			{triage.reasons.map((reason) => {
				const shortfalls = triage.requestKind === "absence" ? staffingShortfallsOf(reason) : null;
				if (shortfalls) return <StaffingShortfalls key={reason.code} shortfalls={shortfalls} />;
				return (
					<li key={reason.code}>
						<span>{text(presentTriageReasonText(reason))}</span>
						{(reason.supportingFacts ?? (reason.facts ? [reason.facts] : [])).map((facts) => {
							const rows = presentTriageFacts(facts, reason.code, locale, numberFormat, text);
							return rows.length ? (
								<ul className="pl-3" key={JSON.stringify(facts)}>
									{rows.map((row) => (
										<li key={row.key}>
											{t("approvals:triage.supportingFact", "{label}: {value}", row)}
										</li>
									))}
								</ul>
							) : null;
						})}
					</li>
				);
			})}
		</ul>
	);
}

/** Every understaffed interval of an absence request, with headcounts only (#2275). */
function StaffingShortfalls({ shortfalls }: { shortfalls: StaffingShortfallFacts[] }) {
	const { t } = useTranslate();
	const locale = useLocale();
	return (
		<li>
			<span>
				{t(
					"approvals:triage.reasons.staffing_shortfall",
					"The requested absence leaves a staffing shortfall.",
				)}
			</span>
			<ul className="pl-3">
				{shortfalls.map((shortfall) => {
					const date = parsePlainDate(shortfall.date);
					return (
						<li
							key={`${shortfall.date}-${shortfall.startTime}-${shortfall.endTime}-${shortfall.subareaName}`}
						>
							<div>
								{formatPlainDate(date, locale, "dateMedium")} · {shortfall.subareaName}
							</div>
							<div className="font-medium text-foreground tabular-nums">
								{t(
									"approvals:triage.staffingShortfallInterval",
									"{weekday}, {startTime}–{endTime} · {available} available · {required} required",
									{
										weekday: formatPlainDate(date, locale, "weekdayLong"),
										startTime: shortfall.startTime,
										endTime: shortfall.endTime,
										available: shortfall.staffCount,
										required: shortfall.minimumStaffCount,
									},
								)}
							</div>
							{shortfall.shiftHref ? (
								<Link
									href={shortfall.shiftHref}
									className="text-primary underline-offset-4 hover:underline focus-visible:underline"
								>
									{t("approvals:triage.openAffectedShift", "Open affected shift")}
								</Link>
							) : null}
						</li>
					);
				})}
			</ul>
		</li>
	);
}
