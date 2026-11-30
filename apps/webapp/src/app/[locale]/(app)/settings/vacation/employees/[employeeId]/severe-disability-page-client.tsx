"use client";

import { useTranslate } from "@tolgee/react";
import { use } from "react";
import { SevereDisabilityStatusCard } from "@/components/settings/vacation/severe-disability-status";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/navigation";

/**
 * An employee's vacation settings page for a holder of the severe disability permission who is no
 * org admin (#2138): the severe disability card alone, never the allowance editor.
 */
export function SevereDisabilityPageClient({
	params,
}: {
	params: Promise<{ employeeId: string }>;
}) {
	const { employeeId } = use(params);
	const { t } = useTranslate();
	return (
		<div className="page-frame">
			<div className="page-measure space-y-6">
				<PageHeader
					title={t("settings.vacation.severeDisability.pageTitle", "Severe disability status")}
				/>
				<SevereDisabilityStatusCard employeeId={employeeId} />
				<div>
					<Button asChild variant="outline">
						<Link href="/settings/vacation/severe-disability">
							{t("settings.vacation.severeDisability.picker.back", "Back to employees")}
						</Link>
					</Button>
				</div>
			</div>
		</div>
	);
}
