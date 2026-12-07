import { compareInstants, type Instant, parseInstant } from "@/lib/datetime/temporal-core";
import { needsFix } from "./needs-fix";
import type { SelfServiceRequestAction, SelfServiceRequestStatus } from "./types";

/** The window of "recent" decisions, up to and including its first instant. */
const RECENT_DECISION_HOURS = 30 * 24;

interface DecidableRequest {
	status: SelfServiceRequestStatus;
	actions: readonly SelfServiceRequestAction[];
	resolvedAt: string | null;
}

/**
 * An approved or rejected request with its decision time. A rejection that needs a fix is counted,
 * and shown, as a required fix only.
 */
export function isDecided<Item extends DecidableRequest>(
	item: Item,
): item is Item & { resolvedAt: string } {
	return (
		(item.status === "approved" || item.status === "rejected") &&
		item.resolvedAt !== null &&
		!needsFix(item)
	);
}

/** Decided within the 30 days before `now`: a "Recent decision". */
export function isRecentlyDecided(item: DecidableRequest, now: Instant): boolean {
	return (
		isDecided(item) &&
		compareInstants(
			parseInstant(item.resolvedAt),
			now.subtract({ hours: RECENT_DECISION_HOURS }),
		) >= 0
	);
}
