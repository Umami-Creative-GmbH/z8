import type { QueryClient } from "@tanstack/react-query";
import type { StatutoryAcknowledgementKind } from "@/lib/statutory/acknowledgement-kinds";
import { queryKeys } from "@/lib/query/keys";
import type { StatutoryReviewDomain } from "@/lib/statutory/review-domains";

// TanStack Query keys of the unified Reviews & Conflicts inbox (#1994), scoped to the organization.

/** The review inbox as the page reads it (#2226): one entry per review domain. */
export const statutoryReviewInboxQueryKeys = {
	/** Every domain of the organization. */
	scope: (organizationId: string) =>
		["contracts", "statutory-review-inbox", organizationId] as const,
	/** One domain, with and without resolved findings. */
	domain: (organizationId: string, domain: StatutoryReviewDomain) =>
		[...statutoryReviewInboxQueryKeys.scope(organizationId), domain] as const,
	read: (organizationId: string, domain: StatutoryReviewDomain, includeResolved: boolean) =>
		[...statutoryReviewInboxQueryKeys.domain(organizationId, domain), includeResolved] as const,
};

/** The maternity evening exceptions (#2119). */
export const eveningExceptionsQueryKey = (organizationId: string) =>
	["contracts", "maternity-evening-exceptions", organizationId] as const;

/** The maternity Sunday and public-holiday exceptions (#2120). */
export const sundayHolidayExceptionsQueryKey = (organizationId: string) =>
	["contracts", "maternity-sunday-holiday-exceptions", organizationId] as const;

/** The ArbZG § 11 Sunday and holiday rest review list (#2123). */
export const sundayRestReviewQueryKey = (organizationId: string) =>
	["contracts", "sunday-rest-reviews", organizationId] as const;

/** Working-student data (#1991): the monitor cards on Employee Detail and the review list. */
export const workingStudentQueryKeys = {
	/** Every working-student monitor card of the organization. */
	monitorScope: (organizationId: string) => ["working-student-monitor", organizationId] as const,
	monitor: (organizationId: string, employeeId: string) =>
		[...workingStudentQueryKeys.monitorScope(organizationId), employeeId] as const,
	reviews: (organizationId: string) =>
		["contracts", "working-student-reviews", organizationId] as const,
};

/** The § 3 ArbZG working-time average review list (#2128). */
export const arbzgWorkingTimeReviewsQueryKey = (organizationId: string) =>
	["contracts", "arbzg-working-time-reviews", organizationId] as const;

export interface StatutoryAcknowledgementHistorySubject {
	readonly employeeId: string;
	readonly acknowledgementKind: StatutoryAcknowledgementKind;
	readonly findingKind: string;
	readonly subjectKey: string;
}

/** Every acknowledgement history of the organization. */
export const statutoryAcknowledgementHistoryScope = (organizationId: string) =>
	["contracts", "statutory-acknowledgement-history", organizationId] as const;

/**
 * After an acknowledgement in the inbox, beside the domain's own review list and monitor: that
 * domain of the review inbox, limits to act on included (a documented Minijob month leaves the
 * rolling 12-month sum), and the organization's acknowledgement histories. `"all"`: after a change
 * that every domain judges by. The Compliance Command Center renders on the server and reads the
 * figures afresh on each visit.
 */
export function invalidateStatutoryReviewViews(
	queryClient: QueryClient,
	organizationId: string,
	domain: StatutoryReviewDomain | "all",
): Promise<unknown> {
	return Promise.all([
		queryClient.invalidateQueries({
			queryKey:
				domain === "all"
					? statutoryReviewInboxQueryKeys.scope(organizationId)
					: statutoryReviewInboxQueryKeys.domain(organizationId, domain),
		}),
		queryClient.invalidateQueries({
			queryKey: statutoryAcknowledgementHistoryScope(organizationId),
		}),
	]);
}

/**
 * After a change to the organization's statutory preferences (warning tiers, the JArbSchG publish
 * block, the working-student daytime band, #2017, the § 7 ArbZG deviation, #2130): every view of its statutory warnings judges
 * anew, the working-student monitor cards, the review lists, Scheduling's compliance warnings and
 * Staffing's suggestions.
 */
export function invalidateOrganizationStatutoryFindings(
	queryClient: QueryClient,
	organizationId: string,
): Promise<unknown> {
	return Promise.all([
		queryClient.invalidateQueries({
			queryKey: workingStudentQueryKeys.monitorScope(organizationId),
		}),
		queryClient.invalidateQueries({ queryKey: workingStudentQueryKeys.reviews(organizationId) }),
		// #2022: judging minor contractors under JArbSchG changes Youth & Apprentice too.
		invalidateStatutoryReviewViews(queryClient, organizationId, "all"),
		queryClient.invalidateQueries({
			queryKey: queryKeys.compliance.scheduleWarningsScope(organizationId),
		}),
		queryClient.invalidateQueries({
			queryKey: queryKeys.shifts.staffingSuggestionsScope(organizationId),
		}),

		// #2123: the warning tiers decide which annual free-Sunday findings warn.
		queryClient.invalidateQueries({ queryKey: sundayRestReviewQueryKey(organizationId) }),
		// #2130: the § 7 ArbZG deviation changes the averages and their acknowledgements.
		queryClient.invalidateQueries({ queryKey: arbzgWorkingTimeReviewsQueryKey(organizationId) }),
	]);
}

export function statutoryAcknowledgementHistoryQueryKey(
	organizationId: string,
	subject: StatutoryAcknowledgementHistorySubject,
	currentInputFingerprint: string,
	currentStatus: string,
) {
	return [
		...statutoryAcknowledgementHistoryScope(organizationId),
		subject.employeeId,
		subject.acknowledgementKind,
		subject.findingKind,
		subject.subjectKey,
		currentInputFingerprint,
		currentStatus,
	] as const;
}
