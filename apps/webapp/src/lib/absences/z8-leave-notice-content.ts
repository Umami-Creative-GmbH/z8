// Mailer only: the notice copy and its catalog never reach a route or the client.
import "server-only";

import { render } from "react-email";
import type { Temporal } from "temporal-polyfill";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { loadEmailTranslator } from "@/lib/email/email-i18n";
import { VacationLeaveNoticeEmail } from "@/lib/email/templates/vacation-leave-notice";

/** A Z8 leave notice exactly as it is sent and kept. */
export interface ComposedLeaveNotice {
	/** The recipient language it is written in. */
	locale: string;
	subject: string;
	bodyText: string;
	bodyHtml: string;
}

/**
 * Writes the Z8 leave notice for one employee and leave year in the recipient language: it states
 * the leave year, the outstanding days and the deadline, asks the employee to request and take
 * the days by then, and warns that untaken days can lapse after it.
 */
export async function composeZ8LeaveNotice(input: {
	locale: string;
	employeeName: string;
	organizationName: string;
	leaveYear: number;
	days: number;
	/** Organization-local deadline, valid through its end. */
	deadline: Temporal.PlainDate;
	/**
	 * A corrected notice (#2086): the incorrect deadline an earlier notice stated, which this notice
	 * replaces.
	 */
	replacesDeadline?: Temporal.PlainDate;
	/** Where the employee requests vacation. */
	actionUrl: string;
}): Promise<ComposedLeaveNotice> {
	const { locale, t } = await loadEmailTranslator(input.locale);
	const deadline = formatPlainDate(input.deadline, locale, "weekdayDateLong");
	const params = {
		year: input.leaveYear,
		days: input.days,
		deadline,
		previousDeadline: input.replacesDeadline
			? formatPlainDate(input.replacesDeadline, locale, "weekdayDateLong")
			: "",
		organization: input.organizationName,
		name: input.employeeName,
	};
	const subject = t(
		"emails.vacationLeaveNotice.subject",
		"Please take your outstanding vacation from {year}",
		params,
	);
	const paragraphs = [
		t("emails.vacationLeaveNotice.greeting", "Hello {name},", params),
		t(
			"emails.vacationLeaveNotice.request",
			"You still have {days, plural, one {# day} other {# days}} of vacation from leave year {year}. {organization} asks you to request and take {days, plural, one {this day} other {these days}} by {deadline}.",
			params,
		),
		...(input.replacesDeadline
			? [
					t(
						"emails.vacationLeaveNotice.correction",
						"This notice corrects an earlier notice that gave {previousDeadline} as the deadline. That date was wrong; the deadline is {deadline}.",
						params,
					),
				]
			: []),
		t(
			"emails.vacationLeaveNotice.warning",
			"Vacation from leave year {year} that you have not taken by the end of {deadline} can lapse.",
			params,
		),
		t(
			"emails.vacationLeaveNotice.contact",
			"If something prevents you from taking these days in time, please talk to {organization} before the deadline.",
			params,
		),
	];
	const details = [
		{
			label: t("emails.vacationLeaveNotice.leaveYear", "Leave year"),
			value: String(input.leaveYear),
		},
		{
			label: t("emails.vacationLeaveNotice.outstandingDays", "Outstanding days"),
			value: t(
				"emails.vacationLeaveNotice.daysValue",
				"{days, plural, one {# day} other {# days}}",
				params,
			),
		},
		{ label: t("emails.vacationLeaveNotice.deadline", "Take by"), value: deadline },
	];
	const bodyText = [
		...paragraphs,
		details.map((row) => `${row.label}: ${row.value}`).join("\n"),
		`${t("emails.vacationLeaveNotice.action", "Request vacation in Z8")}: ${input.actionUrl}`,
	].join("\n\n");
	const bodyHtml = await render(
		VacationLeaveNoticeEmail({
			locale,
			t,
			title: subject,
			paragraphs,
			details,
			actionUrl: input.actionUrl,
		}),
	);
	return { locale, subject, bodyText, bodyHtml };
}
