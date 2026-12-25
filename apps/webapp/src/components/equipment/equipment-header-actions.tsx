"use client";
import {
	IconChevronDown,
	IconHistory,
	IconPackages,
	IconPlus,
	IconRefresh,
	IconSettings,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { type ReactNode, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Link, useRouter } from "@/navigation";

/** A label wider than the page wraps inside its button (#2429). */
const WRAPPING_LABEL = "h-auto min-h-9 shrink whitespace-normal py-1";

/** Reloads the server read; the icon spins until the refreshed page arrives. */
export function EquipmentRefreshButton({ children }: { children?: ReactNode }) {
	const { t } = useTranslate();
	const router = useRouter();
	const [refreshing, startTransition] = useTransition();
	const label = t("settings.equipment.custody.reload", "Reload equipment");
	return (
		<Button
			variant={children ? "outline" : "ghost"}
			size={children ? "default" : "icon"}
			aria-label={label}
			title={label}
			aria-busy={refreshing}
			disabled={refreshing}
			onClick={() => startTransition(() => router.refresh())}
		>
			<IconRefresh
				className={cn("size-4", refreshing && "animate-spin")}
				aria-hidden="true"
			/>
			{children}
		</Button>
	);
}

export function EquipmentSettingsLink() {
	const { t } = useTranslate();
	return (
		<Button asChild variant="outline">
			<Link href="/settings/equipment">
				<IconSettings className="size-4" aria-hidden="true" />
				{t("settings.equipment.settingsLink", "Equipment settings")}
			</Link>
		</Button>
	);
}

/**
 * "Issue equipment" with "New equipment handout" and "Record existing holding"
 * in its attached menu. Where only a historical holding may be recorded (a
 * former employee), that is the one button.
 */
export function EquipmentIssueActions({
	canIssue,
	canRecordHistorical,
	disabled,
	onIssue,
	onRecordHistorical,
	onHandout,
}: {
	canIssue: boolean;
	canRecordHistorical: boolean;
	disabled?: boolean;
	onIssue: () => void;
	onRecordHistorical: () => void;
	/** Starts an equipment handout of several lines (#2174). */
	onHandout?: () => void;
}) {
	const { t } = useTranslate();
	const historicalLabel = t(
		"settings.equipment.historical.title",
		"Record existing holding",
	);
	const menu = canRecordHistorical || !!onHandout;
	if (!canIssue)
		return canRecordHistorical ? (
			<Button
				variant="outline"
				className={WRAPPING_LABEL}
				disabled={disabled}
				onClick={onRecordHistorical}
			>
				<IconHistory className="size-4" aria-hidden="true" />
				{historicalLabel}
			</Button>
		) : null;
	return (
		<div className="flex w-fit max-w-full items-stretch">
			<Button
				className={cn(WRAPPING_LABEL, menu && "rounded-r-none")}
				disabled={disabled}
				onClick={onIssue}
			>
				<IconPlus className="size-4" aria-hidden="true" />
				{t("settings.equipment.custody.issue", "Issue equipment")}
			</Button>
			{menu ? (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							size="icon"
							disabled={disabled}
							className="h-auto rounded-l-none border-l border-primary-foreground/20"
							aria-label={t(
								"settings.equipment.custody.moreIssueOptions",
								"More ways to record equipment",
							)}
						>
							<IconChevronDown className="size-4" aria-hidden="true" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{onHandout ? (
							<DropdownMenuItem onClick={onHandout}>
								<IconPackages aria-hidden="true" />
								{t("settings.equipment.handout.title", "New equipment handout")}
							</DropdownMenuItem>
						) : null}
						{canRecordHistorical ? (
							<DropdownMenuItem onClick={onRecordHistorical}>
								<IconHistory aria-hidden="true" />
								{historicalLabel}
							</DropdownMenuItem>
						) : null}
					</DropdownMenuContent>
				</DropdownMenu>
			) : null}
		</div>
	);
}
