import type { Clock } from "@/lib/datetime/temporal-core";
import { createAbsenceChangeApprovalAdapter } from "./absence-change.adapter";
import { createPeriodSubmissionApprovalAdapter } from "./period-submission.adapter";
import { createPersonalDetailsChangeApprovalAdapter } from "./personal-details-change.adapter";
import type { PeriodSubmissionApprovalSource } from "./period-submission-contract";
import { createApprovalDomainAdapterRegistry } from "./registry";
import type { ApprovalDomainAdapter } from "./types";
import type { OrdinaryWorkPeriodApprovalSource } from "./work-period-contract";

export class ApprovalDomainNotMigratedError extends Error {
	readonly workflowType: string;
	readonly sourceType: string;

	constructor(workflowType: string, sourceType: string) {
		super(
			`Approval domain adapter is not migrated: ${workflowType}/${sourceType}`
		);
		this.name = "ApprovalDomainNotMigratedError";
		this.workflowType = workflowType;
		this.sourceType = sourceType;
	}
}

function notMigratedAdapter<TSource>(
	workflowType: string,
	sourceType: string,
): ApprovalDomainAdapter<TSource> {
	const fail = async (): Promise<never> => {
		throw new ApprovalDomainNotMigratedError(workflowType, sourceType);
	};
	return {
		workflowType: workflowType as never,
		sourceType,
		loadSource: fail,
		getTrustedCapabilities: fail,
		produceRoutingContext: fail,
		preflightCommand: fail,
		preflightTerminal: fail,
		finalizeTerminal: fail,
		projectDisplay: fail,
	};
}

export function createProductionApprovalDomainAdapterRegistry(input: {
	clock?: Clock;
	absence: ApprovalDomainAdapter<unknown>;
	timeCorrection: ApprovalDomainAdapter<unknown>;
	manualTimeSubmission: ApprovalDomainAdapter<OrdinaryWorkPeriodApprovalSource>;
	policyClockOut: ApprovalDomainAdapter<OrdinaryWorkPeriodApprovalSource>;
	/** Canonical-only and self-contained (#1059); defaults to the production adapter. */
	periodSubmission?: ApprovalDomainAdapter<PeriodSubmissionApprovalSource>;
}) {
	const periodSubmission = input.periodSubmission ?? createPeriodSubmissionApprovalAdapter();
	if (
		periodSubmission.workflowType !== "period_submission" ||
		periodSubmission.sourceType !== "period_submission"
	) {
		throw new Error("Adapter registration mismatch for period_submission/period_submission");
	}
	if (
		input.absence.workflowType !== "absence" ||
		input.absence.sourceType !== "absence_entry"
	) {
		throw new Error("Adapter registration mismatch for absence/absence_entry");
	}
	if (
		input.timeCorrection.workflowType !== "time_correction" ||
		input.timeCorrection.sourceType !== "time_entry"
	) {
		throw new Error(
			"Adapter registration mismatch for time_correction/time_entry"
		);
	}
	if (
		input.manualTimeSubmission.workflowType !== "manual_time_submission" ||
		input.manualTimeSubmission.sourceType !== "time_entry"
	) {
		throw new Error(
			"Adapter registration mismatch for manual_time_submission/time_entry"
		);
	}
	if (
		input.policyClockOut.workflowType !== "policy_clock_out" ||
		input.policyClockOut.sourceType !== "time_entry"
	) {
		throw new Error(
			"Adapter registration mismatch for policy_clock_out/time_entry"
		);
	}
	return createApprovalDomainAdapterRegistry({
		absence: input.absence,
		absence_change: createAbsenceChangeApprovalAdapter(input.clock),
		time_correction: input.timeCorrection,
		manual_time_submission: input.manualTimeSubmission,
		policy_clock_out: input.policyClockOut,
		travel_expense: notMigratedAdapter(
			"travel_expense",
			"travel_expense_claim"
		),
		shift_request: notMigratedAdapter("shift_request", "shift_request"),
		compliance_exception: notMigratedAdapter(
			"compliance_exception",
			"compliance_exception"
		),
		period_submission: periodSubmission,
		// Canonical-only and self-contained (#2072): the personal details module decides.
		personal_details_change: createPersonalDetailsChangeApprovalAdapter(),
	});
}
