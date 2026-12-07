import type { Instant } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadStatutoryReviewInbox, type StatutoryReviewInbox } from "../../review-inbox";
import { reviewItemsWith } from "../../review-items";

type ExceptionType = "maternity_evening_exception" | "maternity_sunday_holiday_exception";

/** The exceptions of one type an inbox read lists, the fields of each one's detail beside its own. */
export function exceptionReviewsOf<Type extends ExceptionType>(
	inbox: StatutoryReviewInbox,
	type: Type,
) {
	const summary = inbox.domains.find(({ domain }) => domain === "maternity_protection");
	if (summary?.status !== "loaded" || inbox.unpresentedDomains.includes("maternity_protection")) {
		throw new Error("Maternity protection could not be read");
	}
	return reviewItemsWith(inbox.items, type).map(({ detail, ...item }) => ({ ...item, ...detail }));
}

type Reader = Pick<DatabaseClient, "select" | "query">;
interface Scope {
	readonly organizationId: string;
	readonly now: Instant;
}

const loadMaternityReviews = (db: Reader, scope: Scope) =>
	loadStatutoryReviewInbox(db, { ...scope, read: { domains: ["maternity_protection"] } });

/** The open evening exceptions, as Reviews & Conflicts lists them. */
export async function loadEveningReviews(db: Reader, scope: Scope) {
	return exceptionReviewsOf(await loadMaternityReviews(db, scope), "maternity_evening_exception");
}

/** The open Sunday and holiday exceptions, as Reviews & Conflicts lists them. */
export async function loadSundayHolidayReviews(db: Reader, scope: Scope) {
	return exceptionReviewsOf(
		await loadMaternityReviews(db, scope),
		"maternity_sunday_holiday_exception",
	);
}
