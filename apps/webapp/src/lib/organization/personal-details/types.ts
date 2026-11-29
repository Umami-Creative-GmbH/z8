/**
 * The personal details module's public types (spec #2068). Client-safe: the
 * settings UI renders these views and words these refusals.
 */
import type {
	HealthInsuranceErrors,
	HealthInsuranceInput,
	HealthInsuranceValue,
} from "./health-insurance";
import type { HomeAddressErrors, HomeAddressInput, HomeAddressValue } from "./home-address";
import type { BankAccountErrors, BankAccountInput } from "./validation";

/** The parts of an employee's personal details. */
export const PERSONAL_DETAILS_PARTS = ["bank_account", "health_insurance", "home_address"] as const;
export type PersonalDetailsPart = (typeof PERSONAL_DETAILS_PARTS)[number];

/**
 * A bank account as a viewer sees it. `iban` is null while masked: a decider
 * sees only `ibanLastFour` until they reveal it; the employee always sees their own.
 */
export type BankAccountView = {
	accountHolder: string;
	iban: string | null;
	ibanLastFour: string;
	bic: string | null;
};

/**
 * Health insurance as a viewer sees it, in full for everyone who sees it: a
 * statutory insurer picked from the list carries the name and Betriebsnummer it
 * had when picked; a typed one has no Betriebsnummer.
 */
export type HealthInsuranceView = HealthInsuranceValue;

/**
 * A home address as a viewer sees it (#2108): in full for everyone who sees it,
 * External Contractors' included.
 */
export type HomeAddressView = HomeAddressValue;

/** One row of a part's history: in force from `validFrom`; no value means ended. */
export type PersonalDetailsEntry<Value> = {
	/** A plain calendar day, YYYY-MM-DD. */
	validFrom: string;
	value: Value | null;
};

export type PersonalDetailsHistory<Value> = {
	/** The entry in force on the view's day; null when none was or it was ended. */
	current: PersonalDetailsEntry<Value> | null;
	/** Every entry, latest valid-from first, future-dated ones included. */
	history: PersonalDetailsEntry<Value>[];
};

/** What the viewer may do with these personal details. */
export type PersonalDetailsViewer = {
	/** The viewer is the employee: they see their own in full and change only by request. */
	own: boolean;
	/** The viewer may change and end the details directly. */
	mayChange: boolean;
	/** Whether IBANs are shown in full in this view. */
	revealed: boolean;
};

export type PersonalDetailsView = {
	employeeId: string;
	/** The day `current` is in force on, in the organization's timezone; YYYY-MM-DD. */
	on: string;
	viewer: PersonalDetailsViewer;
	bankAccount: PersonalDetailsHistory<BankAccountView>;
	/**
	 * Null for an External Contractor, who has no health insurance: an earlier
	 * history is kept and shows again once they are an employee again.
	 */
	healthInsurance: PersonalDetailsHistory<HealthInsuranceView> | null;
	homeAddress: PersonalDetailsHistory<HomeAddressView>;
};

export type PersonalDetailsChangeInput =
	| {
			part: "bank_account";
			/** A plain calendar day, YYYY-MM-DD; past days correct history. */
			validFrom: string;
			value: BankAccountInput;
	  }
	| {
			part: "health_insurance";
			/** A plain calendar day, YYYY-MM-DD; past days correct history. */
			validFrom: string;
			value: HealthInsuranceInput;
	  }
	| {
			part: "home_address";
			/** A plain calendar day, YYYY-MM-DD; past days correct history. */
			validFrom: string;
			value: HomeAddressInput;
	  };

export type PersonalDetailsEndInput = {
	part: PersonalDetailsPart;
	/** A plain calendar day, YYYY-MM-DD, from which no value is in force; past days included. */
	validFrom: string;
};

export type PersonalDetailsRefusalCode =
	/** No such employee for this viewer: unknown, another organization's, or no right to see. */
	| "not_found"
	/** The viewer sees these details but may not change them directly. */
	| "not_allowed"
	/** The viewer's own details: changed only by a personal details change request. */
	| "own_details"
	/** No value is in force on or after the end day: there is nothing to end. */
	| "nothing_to_end"
	/** An External Contractor has no health insurance: it is neither recorded nor ended. */
	| "external_contractor"
	/** The employee already has an open request for this part: withdraw it or wait for its decision. */
	| "request_open"
	/** The request is no longer open: it was decided, withdrawn or cancelled. */
	| "request_not_open"
	/** No one may decide the request: no org admin or covering payroll access holder. */
	| "no_decider"
	/**
	 * Someone else may decide the request, but none of them has an employee
	 * record, the one thing an approval can be assigned to: HR sets one up first.
	 */
	| "decider_without_employee_record"
	/** Rejecting a request needs a reason for the employee. */
	| "reason_required"
	/** The input is refused; `details` names each refused field. */
	| "invalid_input";

export type PersonalDetailsRefusalDetails = {
	fields?: BankAccountErrors &
		HealthInsuranceErrors &
		HomeAddressErrors & {
			/** `valid_from_past`: a request takes effect today or later in the organization's timezone. */
			validFrom?: "valid_from_invalid" | "valid_from_past";
			reason?: "reason_too_long";
		};
};

export class PersonalDetailsRefusal extends Error {
	constructor(
		readonly code: PersonalDetailsRefusalCode,
		message: string,
		readonly details?: PersonalDetailsRefusalDetails,
	) {
		super(message);
		this.name = "PersonalDetailsRefusal";
	}
}

/** The longest reason a request or a rejection may carry. */
export const PERSONAL_DETAILS_REQUEST_REASON_MAX_LENGTH = 2000;

export const PERSONAL_DETAILS_REQUEST_STATUSES = [
	"open",
	"approved",
	"rejected",
	"withdrawn",
	"cancelled",
] as const;
export type PersonalDetailsRequestStatus = (typeof PERSONAL_DETAILS_REQUEST_STATUSES)[number];

/**
 * An employee's request to change their own personal details: a value in force
 * from a valid-from of today or later in the organization's timezone, plus an
 * optional note for the decider. One request per part may be open at a time.
 */
export type PersonalDetailsRequestInput =
	| {
			part: "bank_account";
			/** A plain calendar day, YYYY-MM-DD; today or later in the organization's timezone. */
			validFrom: string;
			value: BankAccountInput;
			reason?: string | null;
	  }
	| {
			part: "health_insurance";
			/** A plain calendar day, YYYY-MM-DD; today or later in the organization's timezone. */
			validFrom: string;
			value: HealthInsuranceInput;
			reason?: string | null;
	  }
	| {
			part: "home_address";
			/** A plain calendar day, YYYY-MM-DD; today or later in the organization's timezone. */
			validFrom: string;
			value: HomeAddressInput;
			reason?: string | null;
	  };

type OwnPersonalDetailsRequestFields = {
	id: string;
	status: PersonalDetailsRequestStatus;
	validFrom: string;
	reason: string | null;
	decisionReason: string | null;
	/** Approved at once because no one else may decide. */
	selfApproved: boolean;
	/** ISO instants. */
	submittedAt: string;
	decidedAt: string | null;
};

/**
 * One of the employee's own requests, as they see it: the asked value in full;
 * no health insurance value while they are an External Contractor, whose health
 * insurance is hidden (the request can still be withdrawn).
 */
export type OwnPersonalDetailsRequest = OwnPersonalDetailsRequestFields &
	(
		| { part: "bank_account"; proposed: BankAccountView }
		| {
				part: "health_insurance";
				/** Null while the employee is an External Contractor. */
				proposed: HealthInsuranceView | null;
		  }
		| { part: "home_address"; proposed: HomeAddressView }
	);

type PersonalDetailsRequestCardFields = {
	id: string;
	employeeId: string;
	validFrom: string;
	reason: string | null;
};

/**
 * A request as a decider sees it in the approval inbox: the value in force on
 * its valid-from, which approving it replaces, next to the asked one. IBANs are masked to their last four characters; health
 * insurance is shown in full, as everywhere a decider sees it, except while the
 * employee is an External Contractor: then none is shown.
 */
export type PersonalDetailsRequestCard = PersonalDetailsRequestCardFields &
	(
		| {
				part: "bank_account";
				current: BankAccountView | null;
				proposed: BankAccountView;
		  }
		| {
				part: "health_insurance";
				externalContractor: false;
				/** Null when none is in force on the valid-from. */
				current: HealthInsuranceView | null;
				proposed: HealthInsuranceView;
		  }
		| {
				part: "health_insurance";
				/**
				 * The employee became an External Contractor after asking: their health
				 * insurance is hidden, current and asked alike, and the request can be
				 * rejected but not approved.
				 */
				externalContractor: true;
				current: null;
				proposed: null;
		  }
		| {
				part: "home_address";
				/** Null when none is in force on the valid-from. Shown in full. */
				current: HomeAddressView | null;
				proposed: HomeAddressView;
		  }
	);
