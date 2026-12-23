import { useState } from "react";
import {
	IconLogin2,
	IconSettings,
	IconLoader2,
} from "@tabler/icons-react";
import { useTheme } from "../hooks/useTheme";
import { useI18n } from "../lib/i18n";
import { ThemeToggle } from "./ThemeToggle";
interface LoginScreenProps {
	webappUrl: string;
	authError: string | null;
	onLogin: () => Promise<void>;
	onOpenSettings: () => void;
}
export function LoginScreen({
	webappUrl,
	authError,
	onLogin,
	onOpenSettings,
}: LoginScreenProps) {
	const { t } = useI18n();
	const [opening, setOpening] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const { theme, setTheme, resolvedTheme } = useTheme();
	const login = async () => {
		setOpening(true);
		setError(null);
		try {
			await onLogin();
		} catch (error) {
			setError(String(error));
		} finally {
			setOpening(false);
		}
	};
	return (
		<main className="login-screen">
			<div className="login-header-buttons">
				<ThemeToggle
					theme={theme}
					setTheme={setTheme}
					resolvedTheme={resolvedTheme}
				/>
				<button
					type="button"
					className="settings-button"
					aria-label={t("Open settings")}
					onClick={onOpenSettings}
				>
					<IconSettings size={18} />
				</button>
			</div>
			<div className="login-brand">
				<div className="login-logo">
					<svg aria-hidden="true" height="34" viewBox="0 0 97 140" width="24" xmlns="http://www.w3.org/2000/svg">
						<g transform="translate(4 4) scale(1)">
							<circle cx="13.5" cy="116" fill="#7057FF" r="13.5" />
							<g transform="translate(30 0) scale(1)">
								<path d="M13 12H34V40H58V58H34V94Q34 110 49 110H59V129H45Q13 129 13 97V58H0V40H13Z" fill="currentColor" fillRule="evenodd" />
							</g>
						</g>
					</svg>
				</div>
				<h1 className="login-title">offdot.time</h1>
				<p className="login-subtitle">{t("Your time tracking companion")}</p>
			</div>
			<div className="login-content">
				{webappUrl ? (
					<>
						<button
							type="button"
							onClick={login}
							disabled={opening}
							className="login-button"
						>
							{opening ? (
								<IconLoader2 size={20} className="clock-spinner" />
							) : (
								<IconLogin2 size={20} />
							)}
							{t(opening ? "Opening browser…" : "Sign in with offdot.time")}
						</button>
						<p className="login-hint">
							{t("Complete sign-in in your browser, then return here.")}
						</p>
						<p className="login-hint server-origin">{webappUrl}</p>
					</>
				) : (
					<p>{t("Configure your offdot.time server in settings.")}</p>
				)}
				{(error || authError) && (
					<p role="alert" className="login-error">
						{t("Sign-in failed")}: {error || authError}
					</p>
				)}
			</div>
		</main>
	);
}
