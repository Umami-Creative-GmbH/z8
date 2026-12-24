import { Suspense } from "react";
import { SuspendedBillingContent } from "./suspended-billing-content";
import { SuspendedBillingLoading } from "./suspended-billing-loading";

export default function SuspendedBillingPage() {
	return (
		<Suspense fallback={<SuspendedBillingLoading />}>
			<SuspendedBillingContent />
		</Suspense>
	);
}
