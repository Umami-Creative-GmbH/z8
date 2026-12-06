/**
 * The Maternity protection review list, over the planning horizon and the current roster: evening
 * (#2119) and Sunday and holiday (#2120) exceptions, acknowledgeable as their review projections
 * judge them (a Sunday or holiday finding whose week has no substitute day is not), and the
 * findings only the monitor reports: shifts and recorded work in work-ban and limits periods
 * (#2115, #2117) and missing contractual hours (#2118). It judges and presents in the value-free
 * failure scope, so a failed query never carries a protected employee's id or values to a log or span.
 */
import {
	isMonitorOnlyFinding,
	monitorSubject,
	presentEach,
	reviewSubject,
	type StatutoryReviewList,
} from "../review-list";
import { evaluateStatutoryFindings } from "../scheduling/evaluate";
import { missingWeeklyHoursReviews } from "./contractual-hours";
import { isEveningExceptionFinding } from "./evening-exception";
import { eveningExceptionReviewProjection } from "./evening-exception-review";
import { maternityScheduleContributor } from "./maternity-contributor";
import { maternityLimitDetail } from "./monitor-limits";
import { isSundayHolidayExceptionFinding } from "./sunday-holiday-exception";
import { sundayHolidayExceptionReviewProjection } from "./sunday-holiday-exception-review";

/** The maternity exceptions an org admin can document, each with its review projection. */
const exceptionProjections = [
	{ is: isEveningExceptionFinding, projection: eveningExceptionReviewProjection },
	{ is: isSundayHolidayExceptionFinding, projection: sundayHolidayExceptionReviewProjection },
] as const;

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
						const exception = exceptionProjections.find(({ is }) => is(finding));
						if (exception) {
							return [
								reviewSubject({
									projection: exception.projection,
									evaluation: { finding },
									target: {
										employeeId: finding.employeeId,
										subjectKey: finding.subjectKey,
										periodStart: finding.periodStart,
									},
								}),
							];
						}
						return isMonitorOnlyFinding(finding) ? [monitorSubject(finding)] : [];
					}),
					// Findings on the employee's terms: Scheduling never shows them (#2118).
					...missingHours.map((finding) => monitorSubject(finding)),
				],
				notices: [],
			};
		}),
	// Until #2228 the evening and Sunday and holiday sections load their own lists.
	presents: ["monitor"],
	present: (ctx, subjects) =>
		ctx.protect("maternityProtectionReviewDetail", async () =>
			presentEach(subjects, ({ evaluation }) => maternityLimitDetail(evaluation.finding)),
		),
};
