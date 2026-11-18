"use client";
import { useTranslate } from "@tolgee/react";
import { useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/navigation";

export function ApprovalSettingsReadFailure() {
	const { t } = useTranslate();
	const router = useRouter();
	const [pending, startTransition] = useTransition();
	return (
		<Alert>
			<AlertDescription className="space-y-3">
				<p>
					{t(
						"settings.approvalPolicies.readFailed",
						"Approval settings are unavailable. Retry to check access and load current settings.",
					)}
				</p>
				<Button
					type="button"
					variant="outline"
					disabled={pending}
					onClick={() => startTransition(() => router.refresh())}
				>
					{t("common.retry", "Retry")}
				</Button>
			</AlertDescription>
		</Alert>
	);
}
