"use client";

import { IconUserShield } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useId } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type {
	OwnPersonalDetailsRequest,
	PersonalDetailsView,
} from "@/lib/organization/personal-details/types";
import { BankAccountHistoryList, CurrentBankAccount } from "./bank-account-history";
import { OwnChildrenSection } from "./children-section";
import { CurrentHealthInsurance, HealthInsuranceHistoryList } from "./health-insurance-history";
import { CurrentHomeAddress, HomeAddressHistoryList } from "./home-address-history";
import { OwnPersonalDetailsRequestPanel } from "./own-personal-details-request";

/**
 * The employee's own personal details in their settings (#2069, #2070, #2108):
 * what their organization has on file, in full and read-only; no health
 * insurance for an External Contractor, beyond an open request of theirs to
 * withdraw, but a home address for everyone. Changes go through a personal
 * details change request per part (#2072, #2073, #2108): the open one with
 * withdraw, else a form to request one.
 */
export function OwnPersonalDetailsCard({
	view,
	requests,
}: {
	view: PersonalDetailsView;
	/** The employee's own requests, latest first; none when they could not be read. */
	requests: OwnPersonalDetailsRequest[] | null;
}) {
	const { t } = useTranslate();
	const id = useId();
	// An External Contractor's health insurance is hidden; an open request of theirs
	// still shows, without its values, so they can withdraw it.
	const openHealthInsuranceRequest = requests?.some(
		(request) => request.part === "health_insurance" && request.status === "open",
	);
	return (
		<Card layout="split">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconUserShield className="size-5 text-primary" aria-hidden="true" />
					{t("settings.profile.personalDetails.title", "Personal details")}
				</CardTitle>
				<CardDescription>
					{view.healthInsurance
						? t(
								"settings.profile.personalDetails.descriptionWithChildren",
								"The bank account, health insurance, home address and children your organization has on file for you. You're told by email whenever they change.",
							)
						: t(
								"settings.profile.personalDetails.descriptionWithoutHealthInsurance",
								"The bank account and home address your organization has on file for you. You're told by email whenever they change.",
							)}
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<section aria-labelledby={`${id}-bank-account`} className="space-y-4">
					<h3 id={`${id}-bank-account`} className="text-sm font-semibold">
						{t("settings.personalDetails.bankAccount.title", "Bank account")}
					</h3>
					<CurrentBankAccount bankAccount={view.bankAccount} />
					<BankAccountHistoryList bankAccount={view.bankAccount} on={view.on} />
					{requests ? (
						<OwnPersonalDetailsRequestPanel
							part="bank_account"
							today={view.on}
							requests={requests}
						/>
					) : null}
				</section>
				{view.healthInsurance || openHealthInsuranceRequest ? (
					<section aria-labelledby={`${id}-health-insurance`} className="space-y-4 border-t pt-4">
						<h3 id={`${id}-health-insurance`} className="text-sm font-semibold">
							{t("settings.personalDetails.healthInsurance.title", "Health insurance")}
						</h3>
						{view.healthInsurance ? (
							<>
								<CurrentHealthInsurance healthInsurance={view.healthInsurance} />
								<HealthInsuranceHistoryList healthInsurance={view.healthInsurance} on={view.on} />
							</>
						) : null}
						{requests ? (
							<OwnPersonalDetailsRequestPanel
								part="health_insurance"
								today={view.on}
								requests={requests}
								requestable={view.healthInsurance !== null}
							/>
						) : null}
					</section>
				) : null}
				<section aria-labelledby={`${id}-home-address`} className="space-y-4 border-t pt-4">
					<h3 id={`${id}-home-address`} className="text-sm font-semibold">
						{t("settings.personalDetails.homeAddress.title", "Home address")}
					</h3>
					<CurrentHomeAddress homeAddress={view.homeAddress} />
					<HomeAddressHistoryList homeAddress={view.homeAddress} on={view.on} />
					{requests ? (
						<OwnPersonalDetailsRequestPanel
							part="home_address"
							today={view.on}
							requests={requests}
						/>
					) : null}
				</section>
				<OwnChildrenSection recordedChildren={view.children} today={view.on} requests={requests} />
			</CardContent>
		</Card>
	);
}
