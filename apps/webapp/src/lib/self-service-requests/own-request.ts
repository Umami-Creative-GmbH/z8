import type {
	TravelExpenseReportItemType,
	TravelExpenseReportKind,
} from "@/db/schema/travel-expense";
import type {
	ComplianceExceptionKind,
	SelfServiceRequestAction,
	SelfServiceRequestCounts,
	SelfServiceRequestItem,
	SelfServiceRequestSourceType,
	SelfServiceRequestStatus,
} from "./types";

/*
 * The requester seam (Approvals ADR 0006, spec #2233): each owning context lists
 * one employee's own requests of its kind as typed facts, and each reader writes
 * its own words from them. Client-safe: these types cross to the My Requests
 * client as they are.
 */

/**
 * One of the employee's own requests, as its owning context lists it. Instants
 * are ISO strings, plain dates `YYYY-MM-DD`; nothing here is display text.
 */
export interface OwnRequest<Kind extends SelfServiceRequestSourceType, Facts> {
	sourceType: Kind;
	/** Unique within its kind: list, React and DOM keys are `<kind>:<id>` (`ownRequestKey`). */
	id: string;
	status: SelfServiceRequestStatus;
	/** An ISO instant. */
	submittedAt: string;
	/** An ISO instant: when it was decided, returned, withdrawn or cancelled; null while open. */
	resolvedAt: string | null;
	/** A person's words only, safe for the requester to read; never a system reason. */
	decisionReason: string | null;
	actions: SelfServiceRequestAction[];
	href: string;
	facts: Facts;
}

/**
 * A time correction (#2237): the work period it is about. Several requests may
 * be about one work period; each is listed by its own request or workflow.
 */
export interface TimeCorrectionFacts {
	workPeriodId: string;
}

export type TimeCorrectionOwnRequest = OwnRequest<"time_correction", TimeCorrectionFacts>;

/**
 * A personal details change request (#2072, #2109): the part it changes and the
 * day it takes effect, or for a child the action, which has no day (ADR 0015).
 * Never the asked values, and never which child.
 */
export type PersonalDetailsChangeFacts =
	| {
			part: "bank_account" | "health_insurance" | "home_address";
			/** A plain calendar day, YYYY-MM-DD. */
			validFrom: string;
	  }
	| { part: "child"; action: "add" | "correct" | "remove" };

export type PersonalDetailsChangeOwnRequest = OwnRequest<
	"personal_details_change",
	PersonalDetailsChangeFacts
>;

/** An absence request (#2236): its category's name and its inclusive range of plain dates. */
export interface AbsenceFacts {
	/** Null when the category is not the organization's own: the request is named by its kind. */
	categoryName: string | null;
	/** A plain calendar day, YYYY-MM-DD. */
	startDate: string;
	/** A plain calendar day, YYYY-MM-DD; the range includes it. */
	endDate: string;
}

export type AbsenceOwnRequest = OwnRequest<"absence", AbsenceFacts>;

/**
 * An earlier expense claim (the legacy travel expense claim, before expense
 * reports, #621): its type, its destination, and the amount and currency it
 * was calculated in. The amount is the stored decimal string, never a float.
 */
export interface EarlierExpenseClaimFacts {
	claimType: "receipt" | "mileage" | "per_diem";
	destinationCity: string | null;
	/** As the employee entered it, as the claim's own page shows it. */
	destinationCountry: string | null;
	amount: string;
	currency: string;
}

export type EarlierExpenseClaimOwnRequest = OwnRequest<
	"travel_expense_claim",
	EarlierExpenseClaimFacts
>;

/**
 * An expense report (#1979): what names it, its kind and travel days, and for
 * an adjustment (#615), which copies its original's name and days, the report
 * it adjusts.
 */
export interface ExpenseReportFacts {
	/** The trip purpose, or the standalone expense's description or route; null without one. */
	title: string | null;
	reportKind: TravelExpenseReportKind;
	/** A standalone report's (only) expense type; null for a trip or before an expense exists. */
	itemType: TravelExpenseReportItemType | null;
	/** The first travel day, a plain calendar day (YYYY-MM-DD); null when not given. */
	startDate: string | null;
	/** The last travel day, a plain calendar day (YYYY-MM-DD); null when not given. */
	endDate: string | null;
	/** Only on an adjustment: the report it adjusts, named as that report is, or null. */
	adjustmentOf?: { reportId: string; title: string | null };
}

export type ExpenseReportOwnRequest = OwnRequest<"travel_expense_report", ExpenseReportFacts>;

/**
 * A compliance exception (#2241): the ArbZG limit it covers, how long the employee planned to
 * work past it, and its 24-hour validity window. Never the employee's own reason.
 */
export interface ComplianceExceptionFacts {
	exceptionType: ComplianceExceptionKind;
	/** Null when none was planned. */
	plannedDurationMinutes: number | null;
	/** An ISO instant. */
	validFrom: string;
	/** An ISO instant: undecided from then on, the exception has expired. */
	validUntil: string;
}

export type ComplianceExceptionOwnRequest = OwnRequest<
	"compliance_exception",
	ComplianceExceptionFacts
>;

/**
 * Transitional (spec #2233, slices 1–6): a kind still listed by the central
 * loader. Its envelope fields come from the loader's item; its display text is
 * carried as it was, for today's presenter code. Each slice moves its kind to a
 * typed variant in `OwnRequestVariants`; slice 6 deletes this case.
 */
export interface LegacyOwnRequest<Kind extends SelfServiceRequestSourceType> extends Omit<
	OwnRequest<Kind, never>,
	"facts"
> {
	legacy: Pick<SelfServiceRequestItem, "sourceId" | "title" | "subtitle" | "details">;
}

/**
 * The item each kind's source lists. Indexed by every source type below, so a
 * kind left out is a type error.
 */
export interface OwnRequestVariants {
	time_correction: TimeCorrectionOwnRequest;
	absence: AbsenceOwnRequest;
	travel_expense_claim: EarlierExpenseClaimOwnRequest;
	travel_expense_report: ExpenseReportOwnRequest;
	compliance_exception: ComplianceExceptionOwnRequest;
	personal_details_change: PersonalDetailsChangeOwnRequest;
}

/** One item of the My Requests feed: any kind's own request. */
export type MyRequestsItem = OwnRequestVariants[SelfServiceRequestSourceType];

/** The My Requests feed: the merged requests, their counts and the kinds that failed to load. */
export interface OwnRequestFeed {
	items: MyRequestsItem[];
	counts: SelfServiceRequestCounts;
	failedKinds: SelfServiceRequestSourceType[];
}

/** What My Requests shows: the feed, and the viewer's own zone its instants are read in. */
export interface MyRequestsFeed extends OwnRequestFeed {
	timeZone: string;
}

/** A request's list, React and DOM key: `<kind>:<id>`. */
export function ownRequestKey(item: Pick<MyRequestsItem, "sourceType" | "id">): string {
	return `${item.sourceType}:${item.id}`;
}

/** The kinds a link can focus in My Requests, by their subject. */
export type OwnRequestSubjectKind = "time_correction" | "absence" | "personal_details_change";

/**
 * What a focus link or a cancellation names: the work period a time correction
 * is about (several requests may share it), or the request itself for an
 * absence or a personal details change. Null for a kind no link focuses.
 */
export function ownRequestSubject(
	item: MyRequestsItem,
): { sourceType: OwnRequestSubjectKind; id: string } | null {
	switch (item.sourceType) {
		case "time_correction":
			return { sourceType: item.sourceType, id: item.facts.workPeriodId };
		case "absence":
			return { sourceType: item.sourceType, id: item.id };
		case "personal_details_change":
			return { sourceType: item.sourceType, id: item.id };
		case "travel_expense_claim":
		case "travel_expense_report":
		case "compliance_exception":
			return null;
	}
}
