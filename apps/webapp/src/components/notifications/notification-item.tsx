"use client";

import {
	IconBeach,
	IconCake,
	IconCalendarEvent,
	IconCertificate,
	IconCheck,
	IconCircleFilled,
	IconClock,
	IconDatabaseExport,
	IconDeviceTablet,
	IconNfc,
	IconShield,
	IconUserMinus,
	IconUserShare,
	IconUsers,
	IconUserX,
	IconX,
} from "@tabler/icons-react";
import { useTolgee, useTranslate } from "@tolgee/react";
import { Button } from "@/components/ui/button";
import { getLocalizedNotificationContent } from "@/lib/notifications/localized-notification";
import type { NotificationType, NotificationWithMeta } from "@/lib/notifications/types";
import { cn } from "@/lib/utils";
import { useRouter } from "@/navigation";

interface NotificationItemProps {
	disabled?: boolean;
	notification: NotificationWithMeta;
	onMarkAsRead?: (id: string) => void;
	onDelete?: (id: string) => void;
	onClose?: () => void;
}

/**
 * Get icon and color based on notification type
 */
function getNotificationStyle(type: NotificationType): {
	icon: React.ReactNode;
	bgColor: string;
	iconColor: string;
} {
	switch (type) {
		// Clocking reminders
		case "missed_clock_in_reminder":
		case "forgotten_clock_out_reminder":
		case "break_due_reminder":
		case "period_submission_reminder":
		case "period_submission_sent_back":
		case "driving_licence_reminder":
		case "driving_authorization_suspended":
		case "driving_details_missing_reminder":
		// Approved or rejected: the type covers both outcomes, so it keeps the neutral clock.
		case "period_submission_decided":
			return {
				icon: <IconClock className="size-4" />,
				bgColor: "bg-sky-100 dark:bg-sky-900/30",
				iconColor: "text-sky-600 dark:text-sky-400",
			};

		// A clocking queued on an offline kiosk was refused (#1290)
		case "kiosk_command_refused":
			return {
				icon: <IconDeviceTablet className="size-4" />,
				bgColor: "bg-red-100 dark:bg-red-900/30",
				iconColor: "text-red-600 dark:text-red-400",
			};

		// A kiosk fob was registered at a kiosk (#1507): a security notice, styled like one.
		// So is a change to the employee's personal details (#2069) or, by someone else, to
		// their emergency contacts (#2110).
		case "kiosk_fob_registered":
		case "personal_details_changed":
		case "emergency_contacts_changed":
			return {
				icon: <IconNfc className="size-4" />,
				bgColor: "bg-slate-100 dark:bg-slate-900/30",
				iconColor: "text-slate-600 dark:text-slate-400",
			};

		// Skill expiry reminders (#1143)
		case "skill_expiry_upcoming":
		case "skill_expired_today":
			return {
				icon: <IconCertificate className="size-4" />,
				bgColor: "bg-amber-100 dark:bg-amber-900/30",
				iconColor: "text-amber-600 dark:text-amber-400",
			};

		// Approval notifications
		case "approval_request_submitted":
			return {
				icon: <IconClock className="size-4" />,
				bgColor: "bg-amber-100 dark:bg-amber-900/30",
				iconColor: "text-amber-600 dark:text-amber-400",
			};
		case "approval_request_approved":
			return {
				icon: <IconCheck className="size-4" />,
				bgColor: "bg-green-100 dark:bg-green-900/30",
				iconColor: "text-green-600 dark:text-green-400",
			};
		case "approval_request_rejected":
			return {
				icon: <IconX className="size-4" />,
				bgColor: "bg-red-100 dark:bg-red-900/30",
				iconColor: "text-red-600 dark:text-red-400",
			};

		// Time correction notifications
		case "time_correction_submitted":
			return {
				icon: <IconClock className="size-4" />,
				bgColor: "bg-blue-100 dark:bg-blue-900/30",
				iconColor: "text-blue-600 dark:text-blue-400",
			};
		case "time_correction_approved":
			return {
				icon: <IconCheck className="size-4" />,
				bgColor: "bg-green-100 dark:bg-green-900/30",
				iconColor: "text-green-600 dark:text-green-400",
			};
		case "time_correction_rejected":
			return {
				icon: <IconX className="size-4" />,
				bgColor: "bg-red-100 dark:bg-red-900/30",
				iconColor: "text-red-600 dark:text-red-400",
			};

		// Absence notifications
		case "absence_request_submitted":
			return {
				icon: <IconCalendarEvent className="size-4" />,
				bgColor: "bg-purple-100 dark:bg-purple-900/30",
				iconColor: "text-purple-600 dark:text-purple-400",
			};
		case "absence_request_approved":
			return {
				icon: <IconCheck className="size-4" />,
				bgColor: "bg-green-100 dark:bg-green-900/30",
				iconColor: "text-green-600 dark:text-green-400",
			};
		case "absence_request_rejected":
			return {
				icon: <IconX className="size-4" />,
				bgColor: "bg-red-100 dark:bg-red-900/30",
				iconColor: "text-red-600 dark:text-red-400",
			};
		case "approved_absence_cancelled":
			return {
				icon: <IconCalendarEvent className="size-4" />,
				bgColor: "bg-slate-100 dark:bg-slate-900/30",
				iconColor: "text-slate-600 dark:text-slate-400",
			};
		case "absence_deputy_unavailable":
		// A schedule's owner is no longer an org admin (#988)
		case "scheduled_export_paused":
		// A deactivation opened the person's upcoming shifts (#1440)
		case "employee_deactivation_shifts_opened":
		// Reports left with only a former manager (#1442)
		case "former_employee_reports_without_manager":
		// A former employee regained a membership and needs a rehire (#1672)
		case "former_employee_needs_rehire":
			return {
				icon: <IconUserX className="size-4" />,
				bgColor: "bg-amber-100 dark:bg-amber-900/30",
				iconColor: "text-amber-600 dark:text-amber-400",
			};

		// Deputy on an absence (#1013)
		case "absence_deputy_assigned":
		case "absence_deputy_dates_changed":
		case "absence_deputy_reminder":
		case "approval_cover_started":
		case "approval_cover_return_summary":
			return {
				icon: <IconUserShare className="size-4" />,
				bgColor: "bg-purple-100 dark:bg-purple-900/30",
				iconColor: "text-purple-600 dark:text-purple-400",
			};
		case "absence_deputy_removed":
			return {
				icon: <IconUserMinus className="size-4" />,
				bgColor: "bg-slate-100 dark:bg-slate-900/30",
				iconColor: "text-slate-600 dark:text-slate-400",
			};

		// Team notifications
		case "team_member_added":
		case "team_member_removed":
			return {
				icon: <IconUsers className="size-4" />,
				bgColor: "bg-indigo-100 dark:bg-indigo-900/30",
				iconColor: "text-indigo-600 dark:text-indigo-400",
			};

		// Security notifications
		case "password_changed":
		case "two_factor_enabled":
		case "two_factor_disabled":
			return {
				icon: <IconShield className="size-4" />,
				bgColor: "bg-slate-100 dark:bg-slate-900/30",
				iconColor: "text-slate-600 dark:text-slate-400",
			};

		// A personal data export is ready on My data (#811)
		case "personal_data_export_ready":
		// An org admin exported the employee's personal data (#1166)
		case "personal_data_export_admin_exported":
		// Download your personal data before your departure cutoff (#1173)
		case "personal_data_export_reminder":
			return {
				icon: <IconDatabaseExport className="size-4" />,
				bgColor: "bg-slate-100 dark:bg-slate-900/30",
				iconColor: "text-slate-600 dark:text-slate-400",
			};

		// Reminder notifications
		case "birthday_reminder":
			return {
				icon: <IconCake className="size-4" />,
				bgColor: "bg-pink-100 dark:bg-pink-900/30",
				iconColor: "text-pink-600 dark:text-pink-400",
			};
		case "vacation_balance_alert":
			return {
				icon: <IconBeach className="size-4" />,
				bgColor: "bg-cyan-100 dark:bg-cyan-900/30",
				iconColor: "text-cyan-600 dark:text-cyan-400",
			};

		default:
			return {
				icon: <IconCircleFilled className="size-4" />,
				bgColor: "bg-gray-100 dark:bg-gray-900/30",
				iconColor: "text-gray-600 dark:text-gray-400",
			};
	}
}

export function NotificationItem({
	disabled = false,
	notification,
	onMarkAsRead,
	onDelete,
	onClose,
}: NotificationItemProps) {
	const { t } = useTranslate();
	const tolgee = useTolgee(["language"]);
	const locale = tolgee.getLanguage() || "en";
	const router = useRouter();
	const { icon, bgColor, iconColor } = getNotificationStyle(notification.type);
	const localized = getLocalizedNotificationContent(notification, t, locale);

	const activateNotification = () => {
		// Mark as read if not already
		if (!notification.isRead) {
			onMarkAsRead?.(notification.id);
		}

		// Navigate to action URL if provided
		if (notification.actionUrl) {
			onClose?.();
			router.push(notification.actionUrl);
		}
	};

	const handleMarkAsRead = (e: React.MouseEvent) => {
		e.stopPropagation();
		onMarkAsRead?.(notification.id);
	};

	const handleDelete = (e: React.MouseEvent) => {
		e.stopPropagation();
		onDelete?.(notification.id);
	};

	return (
		<div
			className={cn(
				"group grid min-w-0 grid-cols-1 gap-2 p-3 transition-colors sm:flex sm:items-start sm:gap-3",
				"hover:bg-muted/50",
				!notification.isRead && "bg-muted/30",
			)}
		>
			<button
				type="button"
				disabled={disabled}
				onClick={activateNotification}
				className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
			>
				{/* Icon */}
				<span
					className={cn(
						"hidden shrink-0 items-center justify-center rounded-full p-2 sm:flex",
						bgColor,
					)}
				>
					<span className={iconColor}>{icon}</span>
				</span>

				{/* Content */}
				<span className="min-w-0 flex-1">
					<span className="flex items-start justify-between gap-2">
						<span className={cn("text-sm break-words", !notification.isRead && "font-medium")}>
							{localized.title}
						</span>
						{!notification.isRead && (
							<span className="shrink-0 mt-1.5">
								<IconCircleFilled className="size-2 text-primary" />
							</span>
						)}
					</span>
					<span className="mt-0.5 block break-words text-muted-foreground text-sm">
						{localized.message}
					</span>
					<span className="text-muted-foreground text-xs mt-1 block">
						{localized.timeAgo}
						{" · "}
						{notification.isRead
							? t("common:notifications.filters.read", "Read")
							: t("common:notifications.filters.unread", "Unread")}
					</span>
				</span>
			</button>

			{/* Actions show on hover or focus, and always on touch screens, which cannot hover (#846).
				Button grows each hit area to 44 px there; the gap keeps neighbouring areas apart. */}
			<div className="flex shrink-0 items-center justify-end gap-3 transition-opacity sm:gap-1 sm:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:gap-4 pointer-coarse:opacity-100">
				{!notification.isRead && (
					<Button
						disabled={disabled}
						aria-label={t("common:notifications.actions.markAsRead", "Mark as read")}
						size="icon"
						variant="ghost"
						className="size-7"
						onClick={handleMarkAsRead}
						title={t("common:notifications.actions.markAsRead", "Mark as read")}
					>
						<IconCheck className="size-3.5" />
					</Button>
				)}
				<Button
					disabled={disabled}
					aria-label={t("common:actions.delete", "Delete")}
					size="icon"
					variant="ghost"
					className="size-7 text-muted-foreground hover:text-destructive"
					onClick={handleDelete}
					title={t("common:actions.delete", "Delete")}
				>
					<IconX className="size-3.5" />
				</Button>
			</div>
		</div>
	);
}
