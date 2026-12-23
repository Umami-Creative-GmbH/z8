"use client";

import { useTranslate } from "@tolgee/react";
import { Link } from "@/navigation";

export function InfoFooter() {
	const { t } = useTranslate();

	return (
		<div className="text-balance text-center text-muted-foreground text-xs">
			<div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 *:[a]:hover:text-primary">
				<Link href="/legal/terms">{t("auth.terms.service", "Terms of Service")}</Link>
				{" · "}
				<Link href="/legal/privacy">{t("auth.terms.privacy", "Privacy Policy")}</Link>
				{" · "}
				<Link href="/legal/imprint">{t("info.imprint", "Imprint")}</Link>
				{" · "}
				<Link href="/legal/agb">{t("info.agb", "AGB")}</Link>
				{" · "}
				<Link href="/legal/trust-center">{t("info.trust-center", "Trust Center")}</Link>
				{" · "}
				<Link href="/licenses">{t("info.openSourceLicenses", "Open Source Licenses")}</Link>
			</div>
		</div>
	);
}
