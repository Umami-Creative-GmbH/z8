// Mailer only: the email copy and its catalog never reach a route or the client.
import "server-only";

import type { EmailTranslate } from "../email-i18n";
import { type EmailDetailRow, EmailLayout, EmailText } from "../layout/email-layout";

export interface VacationLeaveNoticeEmailProps {
	/** The recipient language. */
	locale: string;
	/** The `emails` namespace translator in `locale`. */
	t: EmailTranslate;
	/** The heading, already in the recipient language. */
	title: string;
	/** The notice's paragraphs, already in the recipient language. */
	paragraphs: readonly string[];
	/** Leave year, outstanding days and deadline, already in the recipient language. */
	details: readonly EmailDetailRow[];
	/** Where the employee requests the days. */
	actionUrl: string;
}

/**
 * A offdot.time leave notice (#2083): asks the employee to take a leave year's outstanding days by a
 * deadline and warns that they can lapse. The composed text is kept exactly as sent.
 */
export function VacationLeaveNoticeEmail({
	locale,
	t,
	title,
	paragraphs,
	details,
	actionUrl,
}: VacationLeaveNoticeEmailProps) {
	return (
		<EmailLayout
			locale={locale}
			t={t}
			title={title}
			preview={paragraphs[1]}
			details={details}
			action={{
				label: t("emails.vacationLeaveNotice.action", "Request vacation in offdot.time"),
				href: actionUrl,
			}}
		>
			{paragraphs.map((paragraph) => (
				<EmailText key={paragraph}>{paragraph}</EmailText>
			))}
		</EmailLayout>
	);
}
