/**
 * The Maternity protection review list, over the planning horizon and the current roster: evening
 * (#2119) and Sunday and holiday (#2120) exceptions, acknowledgeable as their review projections
 * judge them (a Sunday or holiday finding whose week has no substitute day is not), and the
 * findings only the monitor reports: shifts and recorded work in work-ban and limits periods
 * (#2115, #2117) and missing contractual hours (#2118). It judges and presents in the value-free
 * failure scope, so a failed query never carries a protected employee's id or values to a log or span.
 */
import type { StatutoryFinding } from "../finding";
import {
	isMonitorOnlyFinding,
	type JudgedReviewSubject,
	monitorSubject,
	presentEach,
	reviewsBeforeLimits,
	reviewSubject,
	type StatutoryReviewList,
} from "../review-list";
import { evaluateStatutoryFindings } from "../scheduling/evaluate";
import { missingWeeklyHoursReviews } from "./contractual-hours";
import { isEveningExceptionFinding } from "./evening-exception";
import {
	eveningExceptionDetails,
	eveningExceptionReviewProjection,
} from "./evening-exception-review";
import { maternityScheduleContributor } from "./maternity-contributor";
import { maternityLimitDetail } from "./monitor-limits";
import {
	isSundayHolidayExceptionFinding,
	sundayHolidayReviewStatus,
} from "./sunday-holiday-exception";
import {
	sundayHolidayExceptionDetails,
	sundayHolidayExceptionReviewProjection,
} from "./sunday-holiday-exception-review";

/** A maternity exception an org admin can document, with its review projection; null for any other finding. */
function exceptionSubject(finding: StatutoryFinding): JudgedReviewSubject | null {
	const evaluation = { finding };
	const target = {
		employeeId: finding.employeeId,
		subjectKey: finding.subjectKey,
		periodStart: finding.periodStart,
	};
	if (isEveningExceptionFinding(finding)) {
		return reviewSubject({ projection: eveningExceptionReviewProjection, evaluation, target });
	}
	if (isSundayHolidayExceptionFinding(finding)) {
		return reviewSubject({
			projection: sundayHolidayExceptionReviewProjection,
			evaluation,
			target,
			acknowledgementStatus: sundayHolidayReviewStatus(finding),
		});
	}
	return null;
}

export const maternityProtectionReviewList: StatutoryReviewList = {
	reviewDomain: "maternity_protection",
	coverage: "planning_horizon",
	judge: (ctx) =>
		ctx.protect("maternityProtectionReviewList", async () => {
			const [timezone, roster] = await Promise.all([ctx.timezone(), ctx.roster()]);
			const [findings, missingHours] = await Promise.all([
				evaluateStatutoryFindings(
					ctx.db,
					{
						organizationId: ctx.organizationId,
						timezone,
						window: ctx.horizon,
						employeeIds: roster,
						now: ctx.now,
					},
					[maternityScheduleContributor],
				),
				missingWeeklyHoursReviews(ctx.db, {
					organizationId: ctx.organizationId,
					employeeIds: roster,
					timezone,
					window: ctx.horizon,
				}),
			]);
			return {
				subjects: [
					...findings.flatMap((finding) => {
						const exception = exceptionSubject(finding);
						if (exception) return [exception];
						return isMonitorOnlyFinding(finding) ? [monitorSubject(finding)] : [];
					}),
					// Findings on the employee's terms: Scheduling never shows them (#2118).
					...missingHours.map((finding) => monitorSubject(finding)),
				],
				notices: [],
			};
		}),
	present: (ctx, subjects) =>
		ctx.protect("maternityProtectionReviewDetail", async () => {
			const findings = subjects.map(({ evaluation }) => evaluation.finding);
			const [eveningDetail, sundayHolidayDetail] = await Promise.all([
				eveningExceptionDetails(ctx, findings.filter(isEveningExceptionFinding)),
				sundayHolidayExceptionDetails(ctx, findings.filter(isSundayHolidayExceptionFinding)),
			]);
			return presentEach(subjects, ({ evaluation: { finding } }) => {
				if (isEveningExceptionFinding(finding)) return eveningDetail(finding);
				if (isSundayHolidayExceptionFinding(finding)) return sundayHolidayDetail(finding);
				return maternityLimitDetail(finding);
			});
		}),
	// What to document first, earliest day first; then the limits to act on, most severe first.
	compare: reviewsBeforeLimits((a, b) => a.periodStart.localeCompare(b.periodStart)),
};
