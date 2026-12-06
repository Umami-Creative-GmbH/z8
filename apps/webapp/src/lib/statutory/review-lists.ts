/**
 * The registry of review lists: one per review domain. The review inbox judges through it, and the
 * registry-driven tests cover every list in it, so a new review domain is counted, listed and
 * tested once it is registered here.
 */
import { arbzgWorkingTimeReviewList } from "./arbzg-working-time/review-list";
import { maternityProtectionReviewList } from "./maternity/review-list";
import { minijobReviewList } from "./minijob/review-list";
import { onCallReviewList } from "./on-call/review-list";
import type { StatutoryReviewDomain } from "./review-domains";
import type { StatutoryReviewList } from "./review-list";
import { shortTermReviewList } from "./short-term/review-list";
import { sundayRestReviewList } from "./sunday-rest/review-list";
import { workingStudentReviewList } from "./working-student/review-list";
import { youthApprenticeReviewList } from "./youth/review-list";

export const statutoryReviewLists: Readonly<Record<StatutoryReviewDomain, StatutoryReviewList>> = {
	minijob: minijobReviewList,
	short_term: shortTermReviewList,
	working_student: workingStudentReviewList,
	on_call: onCallReviewList,
	youth_apprentice: youthApprenticeReviewList,
	maternity_protection: maternityProtectionReviewList,
	sunday_holiday_rest: sundayRestReviewList,
	arbzg_working_time: arbzgWorkingTimeReviewList,
};
