"use client";

import { IconArrowUpRight, IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import type { SettingsIconName } from "@/components/settings/settings-config";
import { SETTINGS_ICON_MAP } from "@/components/settings/settings-icons";
import { Badge } from "@/components/ui/badge";
import { Link } from "@/navigation";

interface SettingsCardProps {
	title: string;
	description: string;
	href: string;
	icon: SettingsIconName;
	disabled?: boolean;
	loading?: boolean;
}

export function SettingsCard({
	title,
	description,
	href,
	icon,
	disabled,
	loading,
}: SettingsCardProps) {
	const { t } = useTranslate();
	const Icon = SETTINGS_ICON_MAP[icon];
	const content = (
		<>
			<Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
			<div className="min-w-0 flex-1 space-y-1">
				<div className="flex flex-wrap items-center gap-2 font-medium">
					<span className="break-words">{title}</span>
					{disabled ? (
						<Badge variant="outline">
							{t("settings.notifications.status.disabled", "Disabled")}
						</Badge>
					) : null}
				</div>
				<p className="break-words text-sm leading-relaxed text-muted-foreground">{description}</p>
			</div>
			{loading ? (
				<IconLoader2 aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
			) : null}
			{!loading && !disabled ? (
				<IconArrowUpRight
					aria-hidden="true"
					className="mt-0.5 size-4 shrink-0 text-muted-foreground"
				/>
			) : null}
		</>
	);
	const className = "flex h-full items-start gap-3 rounded-lg border bg-card p-4";
	if (loading || disabled) {
		return (
			<div
				className={className}
				aria-busy={loading || undefined}
				aria-disabled={disabled || undefined}
			>
				{content}
			</div>
		);
	}
	return (
		<Link
			href={href}
			className={`${className} motion-safe:transition-colors hover:border-primary/50 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`}
		>
			{content}
		</Link>
	);
}
