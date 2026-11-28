"use client";

import { IconClockHour4, IconLoader2, IconPencil, IconX } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withdrawOwnPersonalDetailsRequest } from "@/app/[locale]/(app)/settings/employees/personal-details-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import type { OwnPersonalDetailsRequest } from "@/lib/organization/personal-details/types";
import { Link } from "@/navigation";
import { BankAccountForm } from "./bank-account-form";
import { CurrentBankAccount } from "./bank-account-history";
import { useFormatDay } from "./history-list";
import { PERSONAL_DETAILS_REFUSALS } from "./personal-details-copy";

/**
 * The employee's own bank account requests in their settings (#2072): the open
 * one with what was asked and a way to withdraw it, else a form to request a
 * change. A rejection's reason shows until the next request.
 */
export function OwnBankAccountRequest({
	today,
	requests,
}: {
	/** Today in the organization's timezone, YYYY-MM-DD. */
	today: string;
	/** The employee's requests, latest first. */
	requests: OwnPersonalDetailsRequest[];
}) {
	const { t } = useTranslate();
	const formatDay = useFormatDay();
	const router = useRouter();
	const [requesting, setRequesting] = useState(false);
	const [withdrawing, startWithdraw] = useTransition();
	const bankAccountRequests = requests.filter((request) => request.part === "bank_account");
	const open = bankAccountRequests.find((request) => request.status === "open");
	const latest = bankAccountRequests[0];
	const rejected = latest?.status === "rejected" ? latest : null;

	const withdraw = (requestId: string) =>
		startWithdraw(async () => {
			try {
				const result = await withdrawOwnPersonalDetailsRequest({ requestId });
				if (result.success) {
					toast.success(
						t("settings.profile.personalDetails.request.withdrawn", "Request withdrawn."),
					);
				} else {
					toast.error(
						actionErrorMessage(t, result, PERSONAL_DETAILS_REFUSALS, [
							"settings.profile.personalDetails.request.withdrawFailed",
							"Could not withdraw the request. Try again.",
						]),
					);
				}
			} catch {
				toast.error(
					t(
						"settings.profile.personalDetails.request.withdrawFailed",
						"Could not withdraw the request. Try again.",
					),
				);
			}
			router.refresh();
		});

	if (open) {
		return (
			<section
				aria-label={t("settings.profile.personalDetails.request.openLabel", "Open request")}
				className="space-y-3 rounded-lg border border-dashed p-4"
			>
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div className="flex items-center gap-2 text-sm font-medium">
						<IconClockHour4 className="size-4 text-muted-foreground" aria-hidden="true" />
						{t(
							"settings.profile.personalDetails.request.openTitle",
							"Change requested from {date}, waiting for approval",
							{ date: formatDay(open.validFrom) },
						)}
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={withdrawing}
						onClick={() => withdraw(open.id)}
					>
						{withdrawing ? (
							<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
						) : (
							<IconX className="size-4" aria-hidden="true" />
						)}
						{t("settings.profile.personalDetails.request.withdraw", "Withdraw request")}
					</Button>
				</div>
				<CurrentBankAccount
					bankAccount={{
						current: { validFrom: open.validFrom, value: open.proposed },
						history: [],
					}}
				/>
				{open.reason ? (
					<p className="text-sm text-muted-foreground">
						{t("settings.profile.personalDetails.request.yourNote", "Your note: {note}", {
							note: open.reason,
						})}
					</p>
				) : null}
			</section>
		);
	}

	return (
		<div className="space-y-3">
			{rejected ? (
				<Alert>
					<AlertTitle>
						{t(
							"settings.profile.personalDetails.request.rejectedTitle",
							"Your change from {date} was rejected",
							{ date: formatDay(rejected.validFrom) },
						)}
					</AlertTitle>
					<AlertDescription>{rejected.decisionReason}</AlertDescription>
				</Alert>
			) : null}
			{requesting ? (
				<BankAccountForm
					mode="request"
					today={today}
					onSaved={() => {
						setRequesting(false);
						router.refresh();
					}}
					onCancel={() => setRequesting(false)}
				/>
			) : (
				<div className="flex flex-wrap items-center gap-3">
					<Button type="button" variant="outline" size="sm" onClick={() => setRequesting(true)}>
						<IconPencil className="size-4" aria-hidden="true" />
						{t("settings.profile.personalDetails.request.start", "Request a change")}
					</Button>
					{bankAccountRequests.length > 0 ? (
						<Link href="/my-requests" className="text-sm text-muted-foreground underline">
							{t("settings.profile.personalDetails.request.allRequests", "See your requests")}
						</Link>
					) : null}
				</div>
			)}
		</div>
	);
}
