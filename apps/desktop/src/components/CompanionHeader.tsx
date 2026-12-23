import {
	IconSettings,
	IconWifiOff,
	IconExternalLink,
} from "@tabler/icons-react";
import { OrganizationSelector } from "./OrganizationSelector";
import { ThemeToggle } from "./ThemeToggle";
import type { useOrganizations } from "../hooks/useOrganizations";
import type { useTheme } from "../hooks/useTheme";
import { useI18n } from "../lib/i18n";
export function CompanionHeader({
	organizations,
	theme,
	busy,
	offline,
	onOpenSettings,
	onOpenDashboard,
}: {
	organizations: ReturnType<typeof useOrganizations>;
	theme: ReturnType<typeof useTheme>;
	busy: boolean;
	offline: boolean;
	onOpenSettings: () => void;
	onOpenDashboard: () => void;
}) {
	const { t } = useI18n();
	return (
		<header className="app-header">
			<div className="app-header-left">
				<div className="app-header-brand">
					<div className="app-logo">
						<svg aria-hidden="true" height="18" viewBox="0 0 97 140" width="13" xmlns="http://www.w3.org/2000/svg">
							<g transform="translate(4 4) scale(1)">
								<circle cx="13.5" cy="116" fill="#7057FF" r="13.5" />
								<g transform="translate(30 0) scale(1)">
									<path d="M13 12H34V40H58V58H34V94Q34 110 49 110H59V129H45Q13 129 13 97V58H0V40H13Z" fill="currentColor" fillRule="evenodd" />
								</g>
							</g>
						</svg>
					</div>
					<div>
						<h1 className="app-title">offdot.time</h1>
						<div className="app-subtitle">{t("Time tracking")}</div>
					</div>
				</div>
			</div>
			<div className="app-header-actions">
				{offline && (
					<div className="offline-badge">
						<IconWifiOff size={14} aria-hidden="true" />
						<span>{t("Offline")}</span>
					</div>
				)}
				<button
					type="button"
					className="settings-button"
					onClick={onOpenDashboard}
					disabled={busy}
					aria-label={t("Open dashboard")}
					title={t("Open dashboard")}
				>
					<IconExternalLink size={18} aria-hidden="true" />
				</button>
				<ThemeToggle {...theme} />
				<button
					type="button"
					className="settings-button"
					onClick={onOpenSettings}
					disabled={busy}
					aria-label={t("Open settings")}
				>
					<IconSettings size={18} aria-hidden="true" />
				</button>
			</div>
			<div className="app-header-organization">
				<OrganizationSelector
					organizations={organizations.organizations}
					activeOrganizationId={organizations.activeOrganizationId}
					onSwitch={organizations.switchOrganization}
					isSwitching={busy || organizations.isOffline}
				/>
			</div>
		</header>
	);
}
