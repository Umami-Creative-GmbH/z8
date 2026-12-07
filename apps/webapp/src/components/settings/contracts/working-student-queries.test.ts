import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { queryKeys } from "@/lib/query/keys";
import {
	invalidateOrganizationStatutoryFindings,
	statutoryReviewInboxQueryKeys,
	workingStudentQueryKeys,
} from "./statutory-review-query-keys";
import { invalidateWorkingStudentFindings } from "./working-student-queries";

describe("working-student query keys", () => {
	it("scope every key to the organization", () => {
		expect(workingStudentQueryKeys.monitor("org-a", "emp-1")).toContain("org-a");
		expect(workingStudentQueryKeys.monitor("org-a", "emp-1")).not.toEqual(
			workingStudentQueryKeys.monitor("org-b", "emp-1"),
		);
	});

	it("invalidates the employee's monitor card and the organization's Reviews & Conflicts", async () => {
		const client = new QueryClient();
		const keys = {
			card: workingStudentQueryKeys.monitor("org-a", "emp-1"),
			otherCard: workingStudentQueryKeys.monitor("org-a", "emp-2"),
			reviews: statutoryReviewInboxQueryKeys.read("org-a", "working_student", false),
			otherReviews: statutoryReviewInboxQueryKeys.read("org-a", "minijob", false),
			foreignCard: workingStudentQueryKeys.monitor("org-b", "emp-1"),
			foreignReviews: statutoryReviewInboxQueryKeys.read("org-b", "working_student", false),
		};
		for (const key of Object.values(keys)) client.setQueryData(key, { loaded: true });

		await invalidateWorkingStudentFindings(client, "org-a", "emp-1");

		const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
		expect(invalidated(keys.card)).toBe(true);
		expect(invalidated(keys.reviews)).toBe(true);
		expect(invalidated(keys.otherCard)).toBe(false);
		expect(invalidated(keys.otherReviews)).toBe(false);
		expect(invalidated(keys.foreignCard)).toBe(false);
		expect(invalidated(keys.foreignReviews)).toBe(false);
	});

	it("refetches every view of the organization's statutory warnings after a preference change", async () => {
		const client = new QueryClient();
		const week = { startDate: "2026-03-02", endDateExclusive: "2026-03-09" };
		const proposed = {
			subareaId: "sub-1",
			date: "2026-03-04",
			startTime: "08:00",
			endTime: "16:00",
		};
		const ownKeys = {
			card: workingStudentQueryKeys.monitor("org-a", "emp-1"),
			reviews: statutoryReviewInboxQueryKeys.read("org-a", "working_student", false),
			scheduleWarnings: queryKeys.compliance.scheduleWarnings("org-a", week),
			staffing: queryKeys.shifts.staffingSuggestions("org-a", proposed),
			// #2022: judging minor contractors changes Youth & Apprentice.
			minijob: statutoryReviewInboxQueryKeys.read("org-a", "minijob", false),
			youth: statutoryReviewInboxQueryKeys.read("org-a", "youth_apprentice", true),
			// #2130: the § 7 ArbZG deviation changes the averages and their acknowledgements.
			arbzgWorkingTime: statutoryReviewInboxQueryKeys.read("org-a", "arbzg_working_time", false),
		};
		const foreignKeys = {
			card: workingStudentQueryKeys.monitor("org-b", "emp-1"),
			reviews: statutoryReviewInboxQueryKeys.read("org-b", "working_student", false),
			scheduleWarnings: queryKeys.compliance.scheduleWarnings("org-b", week),
			staffing: queryKeys.shifts.staffingSuggestions("org-b", proposed),
			minijob: statutoryReviewInboxQueryKeys.read("org-b", "minijob", false),
			youth: statutoryReviewInboxQueryKeys.read("org-b", "youth_apprentice", true),
			arbzgWorkingTime: statutoryReviewInboxQueryKeys.read("org-b", "arbzg_working_time", false),
		};
		for (const key of [...Object.values(ownKeys), ...Object.values(foreignKeys)]) {
			client.setQueryData(key, { loaded: true });
		}

		await invalidateOrganizationStatutoryFindings(client, "org-a");

		const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
		for (const key of Object.values(ownKeys)) expect(invalidated(key)).toBe(true);
		for (const key of Object.values(foreignKeys)) expect(invalidated(key)).toBe(false);
	});
});
