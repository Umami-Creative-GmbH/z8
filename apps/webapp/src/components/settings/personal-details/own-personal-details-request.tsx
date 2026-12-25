"use client";

import { IconClockHour4, IconLoader2, IconPencil, IconX } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withdrawOwnPersonalDetailsRequest } from "@/app/[locale]/(app)/settings/employees/personal-details-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { actionErrorMessage, type Translate } from "@/lib/organization-action/action-error-message";
import type {
	OwnPersonalDetailsRequest,
	PersonalDetailsPart,
} from "@/lib/organization/personal-details/types";
import { Link } from "@/navigation";
import { PART_ACTIONS } from "./action-row";
import { BankAccountForm } from "./bank-account-form";
import { CurrentBankAccount } from "./bank-account-history";
import { HealthInsuranceForm } from "./health-insurance-form";
import { CurrentHealthInsurance } from "./health-insurance-history";
import { useFormatDay } from "./history-list";
import { HomeAddressForm } from "./home-address-form";
import { CurrentHomeAddress } from "./home-address-history";
import { PERSONAL_DETAILS_REFUSALS } from "./personal-details-copy";

/** A request for a dated part, which takes effect from its valid-from. */
type OwnDatedRequest = Exclude<OwnPersonalDetailsRequest, { part: "child" }>;

/** What the employee asked for, shown as the part's current value is. */
function AskedValue({ request }: { request: OwnDatedRequest }) {
	const { t } = useTranslate();
	if (request.part === "health_insurance") {
		if (!request.proposed) {
			// An External Contractor's health insurance is hidden, what they asked for too.
			return (
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.profile.personalDetails.request.externalContractor",
						"You're now an External Contractor, so this request can't be approved. You can withdraw it.",
					)}
				</p>
			);
		}
		const current = { validFrom: request.validFrom, value: request.proposed };
		return <CurrentHealthInsurance healthInsurance={{ current, history: [] }} />;
	}
	if (request.part === "home_address") {
		const current = { validFrom: request.validFrom, value: request.proposed };
		return <CurrentHomeAddress homeAddress={{ current, history: [] }} />;
	}
	const current = { validFrom: request.validFrom, value: request.proposed };
	return <CurrentBankAccount bankAccount={{ current, history: [] }} />;
}

/** How the open request of a part is named; one static `t()` call per key for the extractor. */
function openRequestLabel(t: Translate, part: PersonalDetailsPart): string {
	switch (part) {
		case "health_insurance":
			return t(
				"settings.profile.personalDetails.request.openHealthInsuranceLabel",
				"Open health insurance request",
			);
		case "home_address":
			return t(
				"settings.profile.personalDetails.request.openHomeAddressLabel",
				"Open home address request",
			);
		case "bank_account":
			return t(
				"settings.profile.personalDetails.request.openBankAccountLabel",
				"Open bank account request",
			);
	}
}

/** The request form of a part. */
function RequestForm({
	part,
	...props
}: {
	part: PersonalDetailsPart;
	today: string;
	onSaved: () => void;
	onCancel: () => void;
}) {
	switch (part) {
		case "health_insurance":
			return <HealthInsuranceForm mode="request" {...props} />;
		case "home_address":
			return <HomeAddressForm mode="request" {...props} />;
		case "bank_account":
			return <BankAccountForm mode="request" {...props} />;
	}
}

/**
 * The employee's own requests for one part of their personal details in their
 * settings (#2072 bank account, #2073 health insurance, #2108 home address): the open one with what
 * was asked and a way to withdraw it, else a form to request a change. A
 * rejection's reason shows until the next request. Each part has its own: one
 * open request per part, both parts at once.
 */
export function OwnPersonalDetailsRequestPanel({
	part,
	today,
	requests,
	requestable = true,
}: {
	part: PersonalDetailsPart;
	/** False when no change to the part may be requested (an External Contractor's health insurance): only an open request shows. */
	requestable?: boolean;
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
	const partRequests = requests.filter(
		(request): request is OwnDatedRequest => request.part === part,
	);
	const open = partRequests.find((request) => request.status === "open");
	const latest = partRequests[0];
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
				aria-label={openRequestLabel(t, part)}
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
					<div className={PART_ACTIONS}>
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
				</div>
				<AskedValue request={open} />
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

	if (!requestable) return null;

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
				<RequestForm
					part={part}
					today={today}
					onSaved={() => {
						setRequesting(false);
						router.refresh();
					}}
					onCancel={() => setRequesting(false)}
				/>
			) : (
				<div className="flex flex-wrap items-center gap-3">
					<div className={PART_ACTIONS}>
						<Button type="button" variant="outline" size="sm" onClick={() => setRequesting(true)}>
							<IconPencil className="size-4" aria-hidden="true" />
							{t("settings.profile.personalDetails.request.start", "Request a change")}
						</Button>
					</div>
					{partRequests.length > 0 ? (
						<Link href="/my-requests" className="text-sm text-muted-foreground underline">
							{t("settings.profile.personalDetails.request.allRequests", "See your requests")}
						</Link>
					) : null}
				</div>
			)}
		</div>
	);
}
