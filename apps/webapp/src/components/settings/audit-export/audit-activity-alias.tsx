import { requireOrgAdminSettingsAccess } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";

export async function AuditActivityAlias({
	searchParams,
}: {
	searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
	await requireOrgAdminSettingsAccess();
	const arrival = new URLSearchParams();
	for (const [key, value] of Object.entries((await searchParams) ?? {})) {
		if (Array.isArray(value)) for (const item of value) arrival.append(key, item);
		else if (value !== undefined) arrival.set(key, value);
	}
	arrival.set("tab", "activity");
	return redirectWithLocale(`/settings/audit-export?${arrival}`);
}
