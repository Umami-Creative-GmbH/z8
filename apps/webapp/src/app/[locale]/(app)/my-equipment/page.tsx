import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { EquipmentRefreshButton } from "@/components/equipment/equipment-header-actions";
import { EquipmentPersonalHeader } from "@/components/equipment/equipment-personal-header";
import { EquipmentPersonalLoading } from "@/components/equipment/equipment-personal-loading";
import { PersonalEquipment } from "@/components/equipment/equipment-workspace";
import { getMyEquipment } from "@/lib/organization/equipment/actions";
import { getTranslate } from "@/tolgee/server";

type Query = Record<string, string | string[] | undefined>;
type Props = {
	/** `assignment`: the assignment to open, e.g. after the holder scanned its label (#2103). */
	searchParams?: Promise<Query>;
};

const reference = z.uuid();

async function PersonalEquipmentContent({ searchParams }: Props = {}) {
	const [t, result, query] = await Promise.all([
		getTranslate(),
		getMyEquipment(),
		searchParams,
	]);
	if (!result.success && result.code === "AuthorizationError") notFound();
	const requested = query?.assignment;
	const open = reference.safeParse(
		Array.isArray(requested) ? requested[0] : requested,
	);
	return (
		<div className="@container/main page-frame flex flex-1 flex-col gap-6">
			{result.success ? (
				<PersonalEquipment
					data={result.data}
					openAssignmentId={open.success ? open.data : undefined}
				/>
			) : (
				<div className="space-y-4">
					<EquipmentPersonalHeader />
					<p role="alert" className="text-sm text-destructive">
						{t(
							"settings.equipment.personal.failed",
							"Your equipment could not be loaded. Reload the page to try again.",
						)}
					</p>
					<EquipmentRefreshButton>
						{t("settings.equipment.custody.reload", "Reload equipment")}
					</EquipmentRefreshButton>
				</div>
			)}
		</div>
	);
}
export default function PersonalEquipmentPage(props: Props) {
	return (
		<Suspense fallback={<EquipmentPersonalLoading />}>
			<PersonalEquipmentContent {...props} />
		</Suspense>
	);
}
