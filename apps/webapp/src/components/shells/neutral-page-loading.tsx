"use client";

import { useTranslate } from "@tolgee/react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * A content-area fallback that names no page, like `NeutralAppFrameLoading` for the app frame.
 * Guarded routes show it while their server guard decides, so nobody sees a page's shape or
 * label before access is settled. Screen readers hear a generic loading label.
 * Pass `frame` for a page that has one of the page widths in docs/refs/ux-language.md.
 */
export function NeutralPageLoading({
	frame,
}: {
	frame?: `page-${"standard" | "wide" | "canvas"}`;
} = {}) {
	const { t } = useTranslate();
	return (
		<div
			aria-busy="true"
			aria-label={t("common.loading", "Loading…")}
			className={cn(frame ?? "page-frame", "flex flex-1 flex-col gap-6")}
			role="status"
		>
			<Skeleton aria-hidden="true" className="h-8 w-48 max-w-full" />
			<Skeleton aria-hidden="true" className="h-64 w-full rounded-xl" />
		</div>
	);
}
