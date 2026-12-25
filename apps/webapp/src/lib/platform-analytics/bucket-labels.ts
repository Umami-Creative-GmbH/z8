import { parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatPlainDate } from "@/lib/datetime/temporal-format";
import type { PlatformAnalyticsPoint } from "./types";

/** A bucket's calendar day or month. The key is a plain date, so no time zone can shift it. */
function bucketLabel(bucketKey: string, locale: string): string {
	return bucketKey.length === 7
		? formatPlainDate(parsePlainDate(`${bucketKey}-01`), locale, "monthYearShort")
		: formatPlainDate(parsePlainDate(bucketKey), locale, "monthDay");
}

/** The series with each point's `label` in the reader's language, for a chart axis or table. */
export function withBucketLabels(series: PlatformAnalyticsPoint[], locale: string) {
	return series.map((point) => ({ ...point, label: bucketLabel(point.bucketKey, locale) }));
}
