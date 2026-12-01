import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EquipmentRefreshButton } from "@/components/equipment/equipment-header-actions";
import { PrintLabelsButton } from "@/components/equipment/equipment-labels";
import { EquipmentLoading } from "@/components/equipment/equipment-loading";
import {
	EquipmentItemDetail,
	EquipmentItemPhotos,
} from "@/components/equipment/equipment-workspace";
import { PageHeader } from "@/components/ui/page-header";
import { getEquipmentItem } from "@/lib/organization/equipment/actions";
import { redirect } from "@/navigation";
import { getTranslate } from "@/tolgee/server";

type Props = { params: Promise<{ locale: string; itemId: string }> };

/**
 * One individually identified item (#2103), the page every equipment label opens.
 * The path is permanent (Organization ADR 0014). Another organization's, an
 * out-of-scope or a missing item, an invalid reference, and equipment switched
 * off all read as not found; its current holder without authority over it is
 * sent to that assignment in My equipment.
 */
async function ItemContent({ params }: Props) {
	const { locale, itemId } = await params;
	const [t, result] = await Promise.all([getTranslate(), getEquipmentItem(itemId)]);
	if (
		!result.success &&
		(result.code === "AuthorizationError" || result.code === "ValidationError")
	)
		notFound();
	const read = result.success ? result.data : null;
	if (read?.kind === "holder")
		return redirect({
			href: `/my-equipment?assignment=${read.assignmentId}`,
			locale,
		});
	return (
		<div className="@container/main page-frame flex flex-1 flex-col gap-6">
			{read ? (
				<EquipmentItemDetail
					item={read.item}
					data={read.view}
					typeOptions={read.typeOptions}
					photos={
						read.view.itemPhotos ? (
							<EquipmentItemPhotos item={read.item} photos={read.view.itemPhotos} />
						) : undefined
					}
					labelAction={
						<PrintLabelsButton
							items={[{ id: read.item.id, identifier: read.item.identifier }]}
						/>
					}
				/>
			) : (
				<div className="space-y-2">
					<PageHeader title={t("settings.equipment.title", "Equipment")} />
					<p role="alert" className="text-sm text-destructive">
						{t(
							"settings.equipment.overview.failed",
							"Equipment could not be loaded. Reload the page to try again.",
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

export default function EquipmentItemPage(props: Props) {
	return (
		<Suspense fallback={<EquipmentLoading variant="detail" />}>
			<ItemContent {...props} />
		</Suspense>
	);
}
