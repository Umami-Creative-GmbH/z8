// Mailer only: the email copy and its catalog never reach a route or the client.
import "server-only";

import {
	FAIR_USE_CONTACT_EMAIL,
	FAIR_USE_POLICY_URL,
	FAIR_USE_PRICING_URL,
} from "@/lib/fair-use/policy";
import type { EmailTranslate } from "../email-i18n";
import { EmailLayout, EmailText } from "../layout/email-layout";

export type FairUseNoticeEmailData = {
	userName: string;
	phase: "notification" | "grace";
	activeUsers: number;
	limit: number;
	/** The last day of the grace period, already formatted in the recipient language. */
	gracePeriodEndsOn: string;
	platformAdminUrl: string;
};

export interface FairUseNoticeEmailProps extends FairUseNoticeEmailData {
	/** The recipient language. */
	locale: string;
	/** The `emails` namespace translator in `locale`. */
	t: EmailTranslate;
}

/** The email's subject in the translator's language; also its heading. */
export function fairUseNoticeSubject(
	t: EmailTranslate,
	phase: FairUseNoticeEmailData["phase"],
): string {
	return phase === "notification"
		? t("emails.fairUse.notificationTitle", "Your installation is above the fair use limit")
		: t("emails.fairUse.graceTitle", "Grace period for the fair use limit has started");
}

/** Tells a platform administrator that the installation has more active users than are free. */
export function FairUseNoticeEmail({
	locale,
	t,
	userName,
	phase,
	activeUsers,
	limit,
	gracePeriodEndsOn,
	platformAdminUrl,
}: FairUseNoticeEmailProps) {
	return (
		<EmailLayout
			locale={locale}
			t={t}
			title={fairUseNoticeSubject(t, phase)}
			details={[
				{ label: t("emails.fairUse.activeUsers", "Active users"), value: String(activeUsers) },
				{ label: t("emails.fairUse.limit", "Fair use limit"), value: String(limit) },
				{
					label: t("emails.fairUse.gracePeriodEndsOn", "Grace period ends on"),
					value: gracePeriodEndsOn,
				},
			]}
			action={{
				label: t("emails.fairUse.action", "Open platform administration"),
				href: platformAdminUrl,
			}}
		>
			<EmailText>{t("emails.common.greeting", "Hi {name},", { name: userName })}</EmailText>
			<EmailText>
				{t(
					"emails.fairUse.exceeded",
					"Your offdot.time installation has had more than {limit} active users for more than 7 days in a row. Up to {limit} active users are free of charge.",
					{ limit },
				)}
			</EmailText>
			<EmailText>
				{t(
					"emails.fairUse.nextSteps",
					"Please get an enterprise license, or reduce the number of active users to {limit} or fewer. All features keep working.",
					{ limit },
				)}
			</EmailText>
			<EmailText>
				{t("emails.fairUse.contact", "Questions or a license: {email}", {
					email: FAIR_USE_CONTACT_EMAIL,
				})}
				<br />
				{t("emails.fairUse.pricing", "Prices: {url}", { url: FAIR_USE_PRICING_URL })}
				<br />
				{t("emails.fairUse.policy", "Fair Usage Policy: {url}", { url: FAIR_USE_POLICY_URL })}
			</EmailText>
		</EmailLayout>
	);
}
