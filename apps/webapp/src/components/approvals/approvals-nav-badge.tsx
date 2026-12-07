"use client";

import { useTranslate } from "@tolgee/react";
import { SidebarMenuBadge } from "@/components/ui/sidebar";
import { useApprovalCounts } from "@/lib/query/use-approval-inbox";

/**
 * The sidebar Approvals item's count: everything pending in the viewer's Approval inbox,
 * "Covering for" sections included. Loaded after the sidebar renders, so counting never delays
 * navigation; decisions refresh it (`approvals` queries). Nothing is shown while loading, on
 * error or at zero.
 */
export function ApprovalsNavBadge() {
	const { t } = useTranslate();
	const { data: counts } = useApprovalCounts();
	const count = Object.values(counts ?? {}).reduce((total, pending) => total + pending, 0);
	if (!count) return null;
	return (
		<SidebarMenuBadge>
			<span aria-hidden="true">{count > 99 ? "99+" : count}</span>
			<span className="sr-only">
				{t(
					"nav.approvalsPending",
					"{count, plural, one {# pending approval} other {# pending approvals}}",
					{ count },
				)}
			</span>
		</SidebarMenuBadge>
	);
}
