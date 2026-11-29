"use client";

import { IconCheck, IconLoader2, IconMail } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import {
	acknowledgeLeaveNotice,
	getMyLeaveNotices,
} from "@/app/[locale]/(app)/settings/vacation/z8-leave-notice-actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useDisplayContext } from "@/hooks/use-display-context";
import type { OwnLeaveNoticeRecord } from "@/lib/absences/z8-leave-notice-store";
import { instantFromDate, parsePlainDate } from "@/lib/datetime/temporal-core";
import { formatInstant, formatPlainDate } from "@/lib/datetime/temporal-format";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query/keys";

/**
 * The leave notices Z8 delivered to the signed-in employee (#2083): the exact text, and an
 * optional acknowledgement. Shows nothing while there are none.
 */
export function MyLeaveNoticesCard() {
	const { t } = useTranslate();
	const displayContext = useDisplayContext();
	const queryClient = useQueryClient();
	const [busy, setBusy] = useState<string | null>(null);
	// The notices also reached the employee by email: while they cannot be loaded, the card stays
	// hidden and React Query retries.
	const { data: notices = [] } = useQuery({
		queryKey: queryKeys.vacationLeave.myNotices,
		queryFn: async (): Promise<OwnLeaveNoticeRecord[]> => {
			const result = await getMyLeaveNotices();
			if (!result.success) throw new Error(result.error);
			return result.data;
		},
	});
	const load = () => queryClient.invalidateQueries({ queryKey: queryKeys.vacationLeave.myNotices });

	if (notices.length === 0) return null;

	async function acknowledgeAndRefresh(noticeId: string) {
		const result = await acknowledgeLeaveNotice({ noticeId });
		if (result.success)
			toast.success(t("absences.leaveNotices.acknowledgedToast", "Notice acknowledged"));
		else
			toast.error(
				actionErrorMessage(
					t,
					result,
					{
						already_acknowledged: [
							"absences.leaveNotices.alreadyAcknowledged",
							"This notice is already acknowledged.",
						],
					},
					["absences.leaveNotices.acknowledgeFailed", "Failed to acknowledge the notice"],
				),
			);
		await load();
	}

	function acknowledge(noticeId: string) {
		setBusy(noticeId);
		return acknowledgeAndRefresh(noticeId).finally(() => setBusy(null));
	}

	return (
		<Card className="min-w-0">
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<IconMail aria-hidden="true" className="size-5" />
					{t("absences.leaveNotices.title", "Notices about your outstanding vacation")}
				</CardTitle>
				<CardDescription>
					{t(
						"absences.leaveNotices.description",
						"Your employer asked you to take these days before they can lapse. Acknowledging a notice is optional.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<ul className="divide-y rounded-md border">
					{notices.map((notice) => (
						<li key={notice.id} className="space-y-3 p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<p className="font-medium">{notice.subject}</p>
								<p className="text-sm text-muted-foreground">
									{t("absences.leaveNotices.deadline", "Take by {deadline}", {
										deadline: formatPlainDate(
											parsePlainDate(notice.deadlineDate),
											displayContext.locale,
											"dateMedium",
										),
									})}
								</p>
							</div>
							<details>
								<summary className="cursor-pointer text-sm text-muted-foreground">
									{t("absences.leaveNotices.showText", "Show the notice")}
								</summary>
								<div className="mt-2 whitespace-pre-wrap break-words rounded-md bg-muted/30 p-3 text-sm">
									{notice.bodyText}
								</div>
							</details>
							<p className="text-xs text-muted-foreground">
								{t("absences.leaveNotices.delivered", "Delivered on {date}", {
									date: formatInstant(
										instantFromDate(new Date(notice.deliveredAt)),
										displayContext,
										"dateTimeMedium",
									),
								})}
							</p>
							{notice.acknowledgedAt ? (
								<p className="flex items-center gap-1 text-sm text-muted-foreground">
									<IconCheck aria-hidden="true" className="size-4" />
									{t("absences.leaveNotices.acknowledged", "Acknowledged on {date}", {
										date: formatInstant(
											instantFromDate(new Date(notice.acknowledgedAt)),
											displayContext,
											"dateTimeMedium",
										),
									})}
								</p>
							) : (
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={busy !== null}
									onClick={() => void acknowledge(notice.id)}
								>
									{busy === notice.id ? (
										<IconLoader2 aria-hidden="true" className="mr-2 size-4 animate-spin" />
									) : null}
									{t("absences.leaveNotices.acknowledge", "Acknowledge")}
								</Button>
							)}
						</li>
					))}
				</ul>
			</CardContent>
		</Card>
	);
}
