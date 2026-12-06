import {
	IconBuildingBank,
	IconCalendarEvent,
	IconClockEdit,
	IconFileDescription,
	IconReceipt,
	IconShieldCheck,
} from "@tabler/icons-react";
import { type PlainDate, parseInstant, parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	formatInstantRange,
	formatPlainDate,
	formatPlainDateRange,
} from "@/lib/datetime/temporal-format";
import type {
	ComplianceExceptionFacts,
	EarlierExpenseClaimFacts,
	ExpenseReportFacts,
	MyRequestsItem,
	OwnRequestVariants,
} from "@/lib/self-service-requests/own-request";
import type {
	ComplianceExceptionKind,
	SelfServiceRequestSourceType,
} from "@/lib/self-service-requests/types";
import { formatMoney } from "@/lib/travel-expenses/format";
import { cancelMyAbsenceRequest, cancelMyTimeCorrectionRequest } from "./actions";

/*
 * How My Requests words each kind of request (Approvals ADR 0006): one entry
 * per kind, worded from its facts, so a kind left out is a type error.
 */

export type Translate = (
	key: string,
	fallback: string,
	params?: Record<string, string | number>,
) => string;

/** What wording a request needs: the translations, the locale and the viewer's own zone. */
export interface PresenterContext {
	t: Translate;
	locale: string;
	timeZone: string;
}

type TablerIcon = typeof IconClockEdit;
type CopyKey = { key: string; fallback: string };
type CancelAction = (subjectId: string) => Promise<{ success: boolean; error?: string }>;

interface RequestPresenter<Kind extends SelfServiceRequestSourceType> {
	/** The kind's name: the type filter option and the card's type line. */
	label: CopyKey;
	icon: TablerIcon;
	/** Shown when the kind failed to load. */
	failure: CopyKey;
	title(item: OwnRequestVariants[Kind], context: PresenterContext): string;
	subtitle(item: OwnRequestVariants[Kind], context: PresenterContext): string;
	/** The kind's existing cancellation, given the request's subject; null where My Requests offers none. */
	cancel: CancelAction | null;
}

type RequestPresenters = { [Kind in SelfServiceRequestSourceType]: RequestPresenter<Kind> };

const REQUEST_PRESENTERS: RequestPresenters = {
	absence: {
		label: { key: "myRequests:myRequests.types.absence", fallback: "Absence" },
		icon: IconCalendarEvent,
		failure: {
			key: "myRequests:myRequests.sourceError.absence",
			fallback: "Absence requests could not be loaded.",
		},
		title: ({ facts }, { t }) =>
			facts.categoryName?.trim() ||
			t("myRequests:myRequests.requests.absence.title", "Absence request"),
		subtitle: ({ facts }, { locale }) =>
			formatStoredDateRange(facts.startDate, facts.endDate, locale) ??
			`${facts.startDate} – ${facts.endDate}`,
		cancel: cancelMyAbsenceRequest,
	},
	time_correction: {
		label: { key: "myRequests:myRequests.types.timeCorrection", fallback: "Time correction" },
		icon: IconClockEdit,
		failure: {
			key: "myRequests:myRequests.sourceError.timeCorrection",
			fallback: "Time correction requests could not be loaded.",
		},
		title: (_item, { t }) =>
			t("myRequests:myRequests.requests.timeCorrection.title", "Time correction request"),
		subtitle: (_item, { t }) =>
			t("myRequests:myRequests.requests.timeCorrection.subtitle", "Correction for a time entry"),
		cancel: cancelMyTimeCorrectionRequest,
	},
	travel_expense_report: {
		label: { key: "myRequests:myRequests.types.expenseReport", fallback: "Expense report" },
		icon: IconFileDescription,
		failure: {
			key: "myRequests:myRequests.sourceError.expenseReport",
			fallback: "Expense reports could not be loaded.",
		},
		title: ({ facts }, { t }) => expenseReportName(facts, t),
		subtitle: ({ facts }, { locale, t }) =>
			[
				expenseReportAdjustmentLabel(facts, t),
				expenseReportKindLabel(facts, t),
				formatStoredDates(facts.startDate, facts.endDate, locale),
			]
				.filter(Boolean)
				.join(" · "),
		cancel: null,
	},
	travel_expense_claim: {
		label: { key: "myRequests:myRequests.types.earlierClaim", fallback: "Earlier claim" },
		icon: IconReceipt,
		failure: {
			key: "myRequests:myRequests.sourceError.earlierClaim",
			fallback: "Earlier claims could not be loaded.",
		},
		title: ({ facts }, { t }) => {
			const { key, fallback } = earlierClaimTitleKeys[facts.claimType];
			return t(key, fallback);
		},
		subtitle: ({ facts }, { locale }) => {
			const destination = [facts.destinationCity, facts.destinationCountry]
				.filter(Boolean)
				.join(", ");
			const amount = formatMoney(locale, facts.amount, facts.currency);
			return destination ? `${destination} · ${amount}` : amount;
		},
		cancel: null,
	},
	compliance_exception: {
		label: {
			key: "myRequests:myRequests.types.complianceException",
			fallback: "Compliance exception",
		},
		icon: IconShieldCheck,
		failure: {
			key: "myRequests:myRequests.sourceError.complianceException",
			fallback: "Compliance exceptions could not be loaded.",
		},
		title: ({ facts }, { t }) => {
			const { key, fallback } = complianceExceptionTitleKeys[facts.exceptionType];
			return t(key, fallback);
		},
		subtitle: ({ facts }, context) => formatComplianceExceptionSubtitle(facts, context),
		cancel: null,
	},
	personal_details_change: {
		label: { key: "myRequests:myRequests.types.personalDetails", fallback: "Personal details" },
		icon: IconBuildingBank,
		failure: {
			key: "myRequests:myRequests.sourceError.personalDetails",
			fallback: "Personal details requests could not be loaded.",
		},
		title: ({ facts }, { t }) => {
			if (facts.part === "child") {
				switch (facts.action) {
					case "add":
						return t(
							"myRequests:myRequests.requests.personalDetails.childAddTitle",
							"Request to add a child",
						);
					case "correct":
						return t(
							"myRequests:myRequests.requests.personalDetails.childCorrectTitle",
							"Request to correct a child",
						);
					case "remove":
						return t(
							"myRequests:myRequests.requests.personalDetails.childRemoveTitle",
							"Request to remove a child",
						);
				}
			}
			switch (facts.part) {
				case "bank_account":
					return t(
						"myRequests:myRequests.requests.personalDetails.bankAccountTitle",
						"Bank account change request",
					);
				case "health_insurance":
					return t(
						"myRequests:myRequests.requests.personalDetails.healthInsuranceTitle",
						"Health insurance change request",
					);
				case "home_address":
					return t(
						"myRequests:myRequests.requests.personalDetails.homeAddressTitle",
						"Home address change request",
					);
			}
		},
		subtitle: ({ facts }, { locale, t }) =>
			// A child request has no day (ADR 0015): its title names the action.
			facts.part === "child"
				? t("myRequests:myRequests.requests.personalDetails.childSubtitle", "Children")
				: t("myRequests:myRequests.requests.personalDetails.subtitle", "From {date}", {
						date: formatStoredDate(facts.validFrom, locale) ?? facts.validFrom,
					}),
		// Withdrawn from the employee's own settings, where the asked values are shown.
		cancel: null,
	},
};

/**
 * The type filter's options: every kind of the table, in the order the table lists them, so the
 * filter cannot leave a kind out.
 */
export const REQUEST_KIND_OPTIONS = Object.keys(
	REQUEST_PRESENTERS,
) as readonly SelfServiceRequestSourceType[];

/**
 * The presenter of the item's own kind. The table is typed per kind; looking
 * it up by the item's own kind is sound, which TypeScript cannot see through
 * the union.
 */
function presenterOf(item: MyRequestsItem): RequestPresenter<SelfServiceRequestSourceType> {
	return REQUEST_PRESENTERS[
		item.sourceType
	] as unknown as RequestPresenter<SelfServiceRequestSourceType>;
}

export function requestKindLabel(kind: SelfServiceRequestSourceType, t: Translate): string {
	const { key, fallback } = REQUEST_PRESENTERS[kind].label;
	return t(key, fallback);
}

/** Each kind's icon, looked up as a component rather than made during render. */
export const REQUEST_KIND_ICONS = Object.fromEntries(
	Object.entries(REQUEST_PRESENTERS).map(([kind, presenter]) => [kind, presenter.icon]),
) as Record<SelfServiceRequestSourceType, TablerIcon>;

export function requestKindFailure(kind: SelfServiceRequestSourceType, t: Translate): string {
	const { key, fallback } = REQUEST_PRESENTERS[kind].failure;
	return t(key, fallback);
}

export function requestTitle(item: MyRequestsItem, context: PresenterContext): string {
	return presenterOf(item).title(item, context);
}

export function requestSubtitle(item: MyRequestsItem, context: PresenterContext): string {
	return presenterOf(item).subtitle(item, context);
}

/** The kind's existing cancellation, or null where My Requests offers none. */
export function requestCancelAction(kind: SelfServiceRequestSourceType): CancelAction | null {
	return REQUEST_PRESENTERS[kind].cancel;
}

const complianceExceptionTitleKeys: Record<ComplianceExceptionKind, CopyKey> = {
	rest_period: {
		key: "myRequests:myRequests.requests.complianceException.restPeriod",
		fallback: "Rest period exception",
	},
	overtime_daily: {
		key: "myRequests:myRequests.requests.complianceException.overtimeDaily",
		fallback: "Daily overtime exception",
	},
	overtime_weekly: {
		key: "myRequests:myRequests.requests.complianceException.overtimeWeekly",
		fallback: "Weekly overtime exception",
	},
	overtime_monthly: {
		key: "myRequests:myRequests.requests.complianceException.overtimeMonthly",
		fallback: "Monthly overtime exception",
	},
};

/** An earlier claim's title names its type, as the finance list's "Earlier {type} claim" does. */
const earlierClaimTitleKeys: Record<EarlierExpenseClaimFacts["claimType"], CopyKey> = {
	receipt: {
		key: "myRequests:myRequests.requests.earlierClaim.receipt",
		fallback: "Earlier receipt claim",
	},
	mileage: {
		key: "myRequests:myRequests.requests.earlierClaim.mileage",
		fallback: "Earlier mileage claim",
	},
	per_diem: {
		key: "myRequests:myRequests.requests.earlierClaim.perDiem",
		fallback: "Earlier per diem claim",
	},
};

/**
 * A report's name, as `reportName` in `components/travel-expenses/report-name.ts` gives it: the
 * trip purpose or the standalone expense's description or route, else an "Untitled …" fallback.
 * Its copy lives in this page's namespace, which is the one loaded here.
 */
function expenseReportName(details: ExpenseReportFacts, t: Translate) {
	if (details.title?.trim()) return details.title;
	if (details.reportKind === "trip") {
		return t("myRequests:myRequests.requests.expenseReport.untitledTrip", "Untitled trip");
	}
	if (details.itemType === "mileage") {
		return t("myRequests:myRequests.requests.expenseReport.untitledMileage", "Untitled mileage");
	}
	return t("myRequests:myRequests.requests.expenseReport.untitledReceipt", "Untitled receipt");
}

/**
 * The report an adjustment adjusts, as the expense history names it. An adjustment copies its
 * original's name and dates, so without this the two would read the same.
 */
function expenseReportAdjustmentLabel(details: ExpenseReportFacts, t: Translate) {
	if (!details.adjustmentOf) return null;
	if (details.adjustmentOf.title) {
		return t(
			"myRequests:myRequests.requests.expenseReport.adjustmentOf",
			"Adjustment of “{title}”",
			{
				title: details.adjustmentOf.title,
			},
		);
	}
	return t(
		"myRequests:myRequests.requests.expenseReport.adjustmentOfUntitled",
		"Adjustment of an earlier report",
	);
}

/** A report's kind, as `reportKindLabel` gives it: trip report, standalone receipt or mileage. */
function expenseReportKindLabel(details: ExpenseReportFacts, t: Translate) {
	if (details.reportKind === "trip") {
		return t("myRequests:myRequests.requests.expenseReport.kind.trip", "Trip report");
	}
	if (details.itemType === "mileage") {
		return t(
			"myRequests:myRequests.requests.expenseReport.kind.standaloneMileage",
			"Standalone mileage",
		);
	}
	return t(
		"myRequests:myRequests.requests.expenseReport.kind.standaloneReceipt",
		"Standalone receipt",
	);
}

function formatPlannedDuration(minutes: number, t: Translate) {
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours > 0 && rest > 0) {
		return t(
			"myRequests:myRequests.requests.complianceException.durationHoursMinutes",
			"{hours} h {minutes} min",
			{ hours, minutes: rest },
		);
	}

	if (hours > 0) {
		return t("myRequests:myRequests.requests.complianceException.durationHours", "{hours} h", {
			hours,
		});
	}

	return t("myRequests:myRequests.requests.complianceException.durationMinutes", "{minutes} min", {
		minutes: rest,
	});
}

/**
 * The planned duration and the 24-hour validity window, read in the viewer's effective time zone
 * (their own setting, else the organization's, else UTC).
 */
function formatComplianceExceptionSubtitle(
	details: ComplianceExceptionFacts,
	{ locale, timeZone, t }: PresenterContext,
) {
	const window = formatInstantRange(
		parseInstant(details.validFrom),
		parseInstant(details.validUntil),
		{ locale, timezone: timeZone },
	);
	const validity = t(
		"myRequests:myRequests.requests.complianceException.validity",
		"Valid: {window} ({timeZone})",
		{ window, timeZone },
	);
	if (details.plannedDurationMinutes === null || details.plannedDurationMinutes <= 0) {
		return validity;
	}

	const planned = t(
		"myRequests:myRequests.requests.complianceException.planned",
		"Planned: {duration}",
		{ duration: formatPlannedDuration(details.plannedDurationMinutes, t) },
	);
	return `${planned} · ${validity}`;
}

/** A stored calendar date ("YYYY-MM-DD"), or null when it cannot be read. */
function readStoredDate(value: string): PlainDate | null {
	try {
		return parsePlainDate(value);
	} catch {
		return null;
	}
}

/** One stored calendar date, formatted in the locale. */
function formatStoredDate(value: string, locale: string) {
	const date = readStoredDate(value);
	return date ? formatPlainDate(date, locale, "dateMedium") : null;
}

/** An inclusive range of stored calendar dates, formatted as one locale range. */
function formatStoredDateRange(startDate: string, endDate: string, locale: string) {
	const start = readStoredDate(startDate);
	const end = readStoredDate(endDate);
	return start && end ? formatPlainDateRange(start, end, locale, "dateMedium") : null;
}

/** A first and last stored calendar date as one locale range, or the one of them given. */
function formatStoredDates(start: string | null, end: string | null, locale: string) {
	const first = start ? readStoredDate(start) : null;
	const last = end ? readStoredDate(end) : null;
	if (first && last) return formatPlainDateRange(first, last, locale, "dateMedium");
	const only = first ?? last;
	return only ? formatPlainDate(only, locale, "dateMedium") : null;
}

/**
 * The day a request instant falls on in the viewer's effective time zone, so it reads on the same
 * day as a validity window.
 */
export function formatRequestDate(instant: string, locale: string, timeZone: string) {
	const day = parseInstant(instant).toZonedDateTimeISO(timeZone).toPlainDate();
	return formatPlainDate(day, locale, "dateMedium");
}
