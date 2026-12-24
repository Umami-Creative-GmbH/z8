/** What the notice needs from FairUsagePolicy.md. Change both together. */
import { HOSTED_APP_URL } from "@/lib/hosted-domain";

/** Active users that are free of charge. */
export const FAIR_USE_LIMIT = 25;
/** The notice starts on the first day after this many consecutive days above the limit. */
export const TOLERATED_DAYS = 7;
export const NOTIFICATION_PHASE_DAYS = 7;
export const GRACE_PERIOD_DAYS = 30;

export const FAIR_USE_CONTACT_EMAIL = "hello@time.offdot.eu";
export const FAIR_USE_PRICING_URL = `${HOSTED_APP_URL}/pricing`;
export const FAIR_USE_POLICY_URL =
	"https://github.com/Umami-Creative-GmbH/offdot.time/blob/main/FairUsagePolicy.md";
