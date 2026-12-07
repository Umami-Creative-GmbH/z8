"use server";

import { z } from "zod";
import { systemClock } from "@/lib/datetime/temporal-core";
import { organizationAction } from "@/lib/organization-action/organization-action";
import { storeStep } from "@/lib/organization-action/store-step";
import {
	loadStatutoryAcknowledgementHistory,
	statutoryAcknowledgementReviewStatuses,
} from "@/lib/statutory/acknowledgement-history";
import {
	statutoryAcknowledgementKindDomains,
	statutoryAcknowledgementKinds,
} from "@/lib/statutory/acknowledgement-kinds";
import { withoutBoundValues } from "@/lib/statutory/maternity/value-free-failure";
import { statutoryReviewPageDomains } from "@/lib/statutory/review-domains";
import { loadStatutoryReviewInbox } from "@/lib/statutory/review-inbox";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";

// The unified statutory Reviews & Conflicts inbox (#1994, #2224), org admins only: the page's read
// of the review inbox, and the audited acknowledgement history of one subject.

export const listStatutoryReviewsAction = organizationAction(
	{
		name: "contracts.statutoryReviews.list",
		requires: "orgAdmin",
		schema: z.strictObject({
			/** A deep link or a refresh after an acknowledgement asks for one; default: all it reads. */
			domains: z.array(z.enum(statutoryReviewPageDomains)).min(1).optional(),
			/** "Show resolved": also the findings a current acknowledgement documents. */
			includeResolved: z.boolean().optional(),
		}),
	},
	({ organizationId, input }) =>
		storeStep("contracts.statutoryReviews.list", (db) =>
			loadStatutoryReviewInbox(db, {
				organizationId,
				now: systemClock.nowInstant(),
				read: {
					domains: input.domains ?? statutoryReviewPageDomains,
					includeResolved: input.includeResolved,
				},
			}),
		),
);

export const listStatutoryAcknowledgementHistoryAction = organizationAction(
	{
		name: "contracts.statutoryReviews.acknowledgementHistory",
		requires: "orgAdmin",
		schema: z.strictObject({
			employeeId: z.uuid(),
			acknowledgementKind: z.enum(statutoryAcknowledgementKinds),
			findingKind: z.string().trim().min(1).max(100),
			subjectKey: z.string().trim().min(1).max(200),
			/**
			 * The finding as the admin sees it: which row documents it. Display only; it never decides
			 * what is recorded.
			 */
			currentInputFingerprint: z.string().max(200),
			currentStatus: z.enum(statutoryAcknowledgementReviewStatuses),
		}),
	},
	({ organizationId, input }) =>
		storeStep("contracts.statutoryReviews.acknowledgementHistory", async (db) => {
			const load = () =>
				loadStatutoryAcknowledgementHistory(db, {
					organizationId,
					subject: {
						employeeId: input.employeeId,
						kind: input.acknowledgementKind,
						findingKind: input.findingKind,
						subjectKey: input.subjectKey,
					},
					currentInputFingerprint: input.currentInputFingerprint,
					currentStatus: input.currentStatus,
				});
			const { [input.acknowledgementKind]: domain } = statutoryAcknowledgementKindDomains;
			return {
				// Acknowledgement times are shown in the organization's zone, never the viewer's.
				timezone: await loadOrganizationTimezone(db, organizationId),
				// #2119: a failed query names no value of a protected employee.
				entries: await (domain === "maternity_protection"
					? withoutBoundValues("loadStatutoryAcknowledgementHistory", load)
					: load()),
			};
		}),
);
