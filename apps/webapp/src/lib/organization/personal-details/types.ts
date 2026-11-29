/**
 * The personal details module's public types (spec #2068). Client-safe: the
 * settings UI renders these views and words these refusals.
 */
import type {
	HealthInsuranceErrors,
	HealthInsuranceInput,
	HealthInsuranceValue,
} from "./health-insurance";
import type { ChildErrors, ChildValue } from "./child";
import type { HomeAddressErrors, HomeAddressInput, HomeAddressValue } from "./home-address";
import type { BankAccountErrors, BankAccountInput } from "./validation";

/** The dated parts of an employee's personal details: each one value with a valid-from history. */
export const PERSONAL_DETAILS_PARTS = ["bank_account", "health_insurance", "home_address"] as const;
export type PersonalDetailsPart = (typeof PERSONAL_DETAILS_PARTS)[number];

/**
 * What a personal details change request is about: a dated part, or one child
 * (#2109). Children are not a dated part (ADR 0015): each is its own record.
 */
export const PERSONAL_DETAILS_REQUEST_PARTS = [...PERSONAL_DETAILS_PARTS, "child"] as const;
export type PersonalDetailsRequestPart = (typeof PERSONAL_DETAILS_REQUEST_PARTS)[number];

/** A child as a viewer sees it (#2109): in full for everyone who sees it. */
export type ChildView = ChildValue & { id: string };

/** What a child request asks for: exactly one child added, corrected or removed. */
export const CHILD_REQUEST_ACTIONS = ["add", "correct", "remove"] as const;
export type ChildRequestAction = (typeof CHILD_REQUEST_ACTIONS)[number];

/**
 * Why a decider removed a child directly. A code, not free text: the audit
 * entry is the removal's only trail, and it never holds a child's name.
 */
export const CHILD_REMOVAL_REASONS = ["recorded_by_mistake", "duplicate", "other"] as const;
export type ChildRemovalReason = (typeof CHILD_REMOVAL_REASONS)[number];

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
	/**
	 * The employee's children, oldest first (#2109). Null for an External
	 * Contractor, who has none: their records are kept and show again once they
	 * are an employee again.
	 */
	children: ChildView[] | null;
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
	/** An External Contractor has no health insurance and no children: neither is recorded or requested. */
	| "external_contractor"
	/** The child is not recorded for this employee: unknown, or removed since. */
	| "child_not_found"
	/** A correction that asks for no change to the child. */
	| "child_unchanged"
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
		HomeAddressErrors &
		ChildErrors & {
			/** `valid_from_past`: a request takes effect today or later in the organization's timezone. */
			validFrom?: "valid_from_invalid" | "valid_from_past";
			/** `reason_required`: removing a child needs a reason. */
			reason?: "reason_too_long" | "reason_required";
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

export type { ChildInput, ChildValue } from "./child";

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
 * no health insurance value, note or decision reason while they are an External
 * Contractor, whose health insurance is hidden (the request can still be
 * withdrawn).
 */
export type OwnPersonalDetailsRequest = OwnPersonalDetailsRequestFields &
	(
		| ((
				| { part: "bank_account"; proposed: BankAccountView }
				| {
						part: "health_insurance";
						/** Null while the employee is an External Contractor. */
						proposed: HealthInsuranceView | null;
				  }
				| { part: "home_address"; proposed: HomeAddressView }
		  ) & { /** A plain calendar day, YYYY-MM-DD. */ validFrom: string })
		| OwnChildRequest
	);

/**
 * One of the employee's own child requests (#2109): its action on one child,
 * readable after the child is removed. No values while the employee is an
 * External Contractor, whose children are hidden (the request can still be
 * withdrawn).
 */
export type OwnChildRequest = {
	part: "child";
	validFrom: null;
	action: ChildRequestAction;
	/** The child a correction or removal is about; null for an addition. */
	childId: string | null;
	/** The child as recorded when asked; null for an addition. */
	child: ChildValue | null;
	/** The asked child of an addition or a correction; null for a removal. */
	proposed: ChildValue | null;
	externalContractor: boolean;
};

type PersonalDetailsRequestCardFields = {
	id: string;
	employeeId: string;
	reason: string | null;
};

/**
 * A request as a decider sees it in the approval inbox: the value in force on
 * its valid-from, which approving it replaces, next to the asked one. IBANs are masked to their last four characters; health
 * insurance is shown in full, as everywhere a decider sees it, except while the
 * employee is an External Contractor: then neither it nor the employee's note is
 * shown.
 */
export type PersonalDetailsRequestCard = PersonalDetailsRequestCardFields &
	((DatedPersonalDetailsRequestCard & { validFrom: string }) | PersonalDetailsChildRequestCard);

/**
 * A child request as a decider sees it (#2109): the action, then the asked
 * child for an addition, before and after for a correction (the child as now
 * recorded, and with the asked fields applied), or the child for a removal, all
 * in full. A correction or removal of a child removed since shows what the
 * request captured and can only be rejected, as can any child request once the
 * employee is an External Contractor (then no values are shown).
 */
export type PersonalDetailsChildRequestCard = {
	part: "child";
	validFrom: null;
	action: ChildRequestAction;
	childId: string | null;
	/** The child before: none for an addition. */
	current: ChildValue | null;
	/** The child after: none for a removal. */
	proposed: ChildValue | null;
	/** The child was removed since the request was made. */
	childRemoved: boolean;
	externalContractor: boolean;
};

type DatedPersonalDetailsRequestCard =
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
			 * insurance is hidden, current and asked alike, with the request's note
			 * (`reason` is null), and the request can be rejected but not approved.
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
	  };
