/**
 * Documents an occasional unforeseeable Minijob exceedance (§ 8 Abs. 1b SGB IV, #1989) through the
 * documenting command (`documenting/`). The month is judged again by its review projection: a month
 * above twice its cap, or a third exceedance month within 12 months, is not acknowledgeable, which
 * wins over a changed fingerprint. The admin documents the total they were shown, within one
 * material step of the month's total now (`documented-total.ts`). Callers authorize org admins
 * first.
 */
import { plainDateAt } from "@/lib/datetime/temporal-core";
import { defineDocumentation } from "../documenting/define-documentation";
import { invalidSubject, type StatutoryDocumentationRefusal } from "../documenting/refusals";
import type { StatutoryFinding } from "../finding";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import type { StatutoryReviewProjection } from "../review-projection";
import { type DocumentedTotalEvidence, documentShownTotal } from "./documented-total";
import { evaluateMinijobEarnings } from "./evaluate-minijob";
import {
	addMonths,
	type JudgedMinijobMonth,
	MINIJOB_EXCEEDANCE_ACKNOWLEDGEMENT,
	MINIJOB_MONTHLY_FINDING,
} from "./minijob-months";

export type MinijobExceedanceRefusal =
	| Extract<
			StatutoryDocumentationRefusal,
			"statutory_invalid_subject" | "statutory_finding_not_found" | "statutory_finding_changed"
	  >
	/** Above twice the cap, or the third exceedance within 12 months. */
	| "minijob_exceedance_not_acknowledgeable";

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** One Minijob month of one employee, as the admin was shown it. */
export interface MinijobExceedanceTarget {
	readonly employeeId: string;
	/** `YYYY-MM`. */
	readonly month: string;
}

/** The month's monthly-cap finding and its judged figures. */
export interface MinijobMonthEvaluation {
	readonly finding: StatutoryFinding;
	readonly month: JudgedMinijobMonth;
}

/** Judges one Minijob month again, alone. */
export const minijobExceedanceReviewProjection: StatutoryReviewProjection<
	MinijobExceedanceTarget,
	MinijobMonthEvaluation
> = {
	reviewDomain: "minijob",
	async rejudge(ctx, target) {
		// Independent reads on the action's pool-backed client.
		const [timezone, preferences] = await Promise.all([
			ctx.timezone(),
			loadOrganizationStatutoryPreferences(ctx.db, ctx.organizationId),
		]);
		const { findings, employees } = await evaluateMinijobEarnings(ctx.db, {
			organizationId: ctx.organizationId,
			timezone,
			employeeIds: [target.employeeId],
			months: { from: target.month, until: addMonths(target.month, 1) },
			preferences,
			now: ctx.now,
		});
		const finding = findings.find(
			(candidate) =>
				candidate.kind === MINIJOB_MONTHLY_FINDING && candidate.subjectKey === target.month,
		);
		const month = employees.get(target.employeeId)?.find((m) => m.month === target.month);
		return finding && month ? { finding, month } : null;
	},
	acknowledgeable({ month }) {
		if (month.exceedance?.acknowledgeable) return { status: "acknowledgeable" };
		return {
			status: "not_acknowledgeable",
			refusal: "minijob_exceedance_not_acknowledgeable" satisfies MinijobExceedanceRefusal,
			message:
				"This month cannot count as an unforeseeable exceedance: it is above twice the limit or the third exceedance within 12 months",
			field: "month",
			// Whatever else changed, the admin is told the month can no longer be documented.
			appliesOnWrite: "before_fingerprint",
		};
	},
};

/** Documents one Minijob month as an unforeseeable exceedance, with the total shown. */
export const acknowledgeMinijobExceedance = defineDocumentation({
	acknowledgementKind: MINIJOB_EXCEEDANCE_ACKNOWLEDGEMENT,
	projection: minijobExceedanceReviewProjection,
	fields: { findingNotFound: "month", findingChanged: "month" },
	checkRequest(target: MinijobExceedanceTarget) {
		if (!MONTH_PATTERN.test(target.month)) throw invalidSubject("month", "Choose a calendar month");
	},
	async prepare(ctx, { finding, month }, evidence: DocumentedTotalEvidence) {
		return documentShownTotal(month, evidence, {
			amountsCents: finding.adminDetail?.amountsCents ?? {},
			metadata: { evaluatedOn: plainDateAt(ctx.now, await ctx.timezone()).toString() },
		});
	},
});
