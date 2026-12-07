import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { Instant } from "@/lib/datetime/temporal-core";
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

/** The open exceptions of one type, as Reviews & Conflicts lists them. */
export async function loadExceptionReviews<Type extends ExceptionType>(
	db: Pick<DatabaseClient, "select" | "query">,
	input: { readonly organizationId: string; readonly now: Instant },
	type: Type,
) {
	const inbox = await loadStatutoryReviewInbox(db, {
		...input,
		read: { domains: ["maternity_protection"] },
	});
	return exceptionReviewsOf(inbox, type);
}
