import { maternityScheduleContributor } from "../maternity/maternity-contributor";
import { apprenticeReleaseScheduleContributor } from "../apprenticeship/release-conflict-contributor";
import { minijobScheduleContributor } from "../minijob/minijob-schedule-contributor";
import { onCallScheduleContributor } from "../on-call/contributor";
import { shortTermScheduleContributor } from "../short-term/contributor";
import { sundayRestScheduleContributor } from "../sunday-rest/contributor";
import { workingStudentScheduleContributor } from "../working-student/contributor";
import { jarbschgScheduleContributor } from "../youth/jarbschg-contributor";
import type { StatutoryScheduleContributor } from "./contributor";

/**
 * Statutory monitors that judge shifts in Scheduling (publish evaluation, compliance banner)
 * and Staffing suggestions. Each Milestone 2 monitor adds one import and one entry below.
 * Keep the entries in ticket order to make parallel merges trivial.
 */
export const statutoryScheduleContributors: readonly StatutoryScheduleContributor[] = [
	// #1989 Minijob
	minijobScheduleContributor,
	// #1990 Short-term employment
	shortTermScheduleContributor,
	// #1991 Working student
	workingStudentScheduleContributor,
	// #1992 § 12 TzBfG on-call
	onCallScheduleContributor,
	// #1993 JArbSchG / BBiG
	jarbschgScheduleContributor,
	apprenticeReleaseScheduleContributor,
	// #2058 MuSchG (#2115 onwards)
	maternityScheduleContributor,
	// #2123 ArbZG § 11 Sunday and holiday rest (advisory: never in the blocking list below)
	sundayRestScheduleContributor,
];

/**
 * The registered monitors whose findings may set `blocksPublication`. The publish block's guards
 * evaluate only these: an edit of a published shift runs inside the save transaction with the
 * shift row locked, and a publication judges the drafts it publishes inside the publish
 * transaction with those drafts locked (after an early check outside it, before the planner
 * acknowledges warnings). A monitor that starts blocking publication is added here too.
 */
export const statutoryBlockingScheduleContributors: readonly StatutoryScheduleContributor[] = [
	jarbschgScheduleContributor,
	apprenticeReleaseScheduleContributor,
	maternityScheduleContributor,
];

/**
 * The blocking monitors no organization preference switches off (#2058): a maternity protection
 * record always blocks. The edit guard runs only these while the JArbSchG publish block is off.
 */
export const alwaysBlockingScheduleContributors: readonly StatutoryScheduleContributor[] = [
	maternityScheduleContributor,
];
