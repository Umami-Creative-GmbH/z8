import { Suspense } from "react";
import { AuditActivityAlias } from "@/components/settings/audit-export/audit-activity-alias";

export default function AuditLogPage({
	searchParams,
}: {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	return (
		<Suspense fallback={null}>
			<AuditActivityAlias searchParams={searchParams} />
		</Suspense>
	);
}
