import { IconAlertTriangle } from "@tabler/icons-react";
import { getLocale } from "next-intl/server";
import { connection } from "next/server";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { systemClock } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import { type FairUseNotice, getFairUseNotice } from "@/lib/fair-use/notice";
import {
	FAIR_USE_CONTACT_EMAIL,
	FAIR_USE_POLICY_URL,
	FAIR_USE_PRICING_URL,
} from "@/lib/fair-use/policy";
import { createLogger } from "@/lib/logger";
import { getTranslate } from "@/tolgee/server";

const logger = createLogger("FairUseNotice");
const LINK_CLASS = "font-medium text-foreground underline underline-offset-4";

/** Render only for platform administrators: the caller confirms the session first. */
export async function FairUseNoticeSection() {
	// The notice depends on the current day.
	await connection();
	let notice: FairUseNotice | null;
	try {
		notice = await getFairUseNotice(systemClock.nowInstant());
	} catch (error) {
		// Secondary to the overview, which has to stay usable without it.
		logger.error({ error }, "Failed to read the fair use notice");
		return null;
	}
	if (!notice) return null;

	const [t, locale] = await Promise.all([getTranslate(), getLocale()]);
	const deadline = formatPlainDate(notice.gracePeriodEndsOn, locale, "dateMedium");
	return (
		<Alert role="region" aria-labelledby="platform-overview-fair-use">
			<IconAlertTriangle className="text-amber-700 dark:text-amber-400" aria-hidden="true" />
			<AlertTitle>
				<h2 id="platform-overview-fair-use">
					{t("admin:admin.overview.fairUse.title", "Fair use limit exceeded")}
				</h2>
			</AlertTitle>
			<AlertDescription className="space-y-2">
				<p>
					{t(
						"admin:admin.overview.fairUse.count",
						"This installation had {activeUsers} active users at the last daily count on {countedOn}. It has been above the limit for more than 7 days in a row. Up to {limit} active users are free of charge.",
						{
							activeUsers: notice.activeUsers,
							countedOn: formatPlainDate(notice.countedOn, locale, "dateMedium"),
							limit: notice.limit,
						},
					)}
				</p>
				<p>
					{t(
						"admin:admin.overview.fairUse.nextSteps",
						"Please get an enterprise license, or reduce the number of active users to {limit} or fewer. All features keep working.",
						{ limit: notice.limit },
					)}{" "}
					{notice.phase === "graceEnded"
						? t(
								"admin:admin.overview.fairUse.gracePeriodEnded",
								"The grace period ended on {date}.",
								{ date: deadline },
							)
						: t(
								"admin:admin.overview.fairUse.gracePeriodEnds",
								"The grace period ends on {date}.",
								{ date: deadline },
							)}
				</p>
				<p className="flex flex-wrap gap-x-4 gap-y-1">
					<a href={`mailto:${FAIR_USE_CONTACT_EMAIL}`} className={LINK_CLASS}>
						{FAIR_USE_CONTACT_EMAIL}
					</a>
					<a href={FAIR_USE_PRICING_URL} className={LINK_CLASS}>
						{t("admin:admin.overview.fairUse.pricing", "Prices and licenses")}
					</a>
					<a href={FAIR_USE_POLICY_URL} className={LINK_CLASS}>
						{t("admin:admin.overview.fairUse.policy", "Fair Usage Policy")}
					</a>
				</p>
			</AlertDescription>
		</Alert>
	);
}
