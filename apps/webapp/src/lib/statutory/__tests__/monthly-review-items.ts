/**
 * The Minijob exceedance months and Berufsmäßigkeit prompts of an organization as Reviews &
 * Conflicts lists them, through the review inbox.
 */
import { db } from "@/db";
import type { Instant } from "@/lib/datetime/temporal-core";
import { loadStatutoryReviewInbox } from "../review-inbox";
import { reviewItemsWith, type StatutoryReviewItemWith } from "../review-items";

export type MinijobExceedanceItem = StatutoryReviewItemWith<"minijob_exceedance">;
export type BerufsmaessigkeitItem = StatutoryReviewItemWith<"short_term_berufsmaessigkeit">;

interface Read {
	readonly organizationId: string;
	readonly now: Instant;
	/** Also what a current acknowledgement documents. */
	readonly includeResolved?: boolean;
}

async function itemsOf(domain: "minijob" | "short_term", read: Read) {
	const { items } = await loadStatutoryReviewInbox(db, {
		organizationId: read.organizationId,
		now: read.now,
		read: { domains: [domain], includeResolved: read.includeResolved },
	});
	return items;
}

export async function minijobExceedanceItems(read: Read): Promise<MinijobExceedanceItem[]> {
	return reviewItemsWith(await itemsOf("minijob", read), "minijob_exceedance");
}

export async function berufsmaessigkeitItems(read: Read): Promise<BerufsmaessigkeitItem[]> {
	return reviewItemsWith(await itemsOf("short_term", read), "short_term_berufsmaessigkeit");
}
