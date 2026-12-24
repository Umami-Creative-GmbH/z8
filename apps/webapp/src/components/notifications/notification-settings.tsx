"use client";

import {
	IconBell,
	IconBrandDiscord,
	IconBrandSlack,
	IconBrandTeams,
	IconBrandTelegram,
	IconCalendar,
	IconCalendarEvent,
	IconCheck,
	IconClock,
	IconDeviceMobile,
	IconExclamationCircle,
	IconFileText,
	IconLoader2,
	IconMail,
	IconReceipt,
	IconRefresh,
	IconShield,
	IconUsers,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useMemberChatLinks } from "@/hooks/use-member-chat-links";
import { useNotificationPreferences } from "@/hooks/use-notification-preferences";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import type { ChatLinkProofPurpose } from "@/app/[locale]/(app)/settings/notifications/chat-link-actions";
import type { ChatInstallationProvider } from "@/db/schema/chat-installations";
import type { AbsenceDeputyNotificationType } from "@/lib/absences/deputy-notification-types";
import {
	hasMandatoryEmail,
	hasMandatoryInbox,
	isDeliveredOnlyInAppAndByEmail,
	NOTIFICATION_CHANNELS,
	type NotificationChannel,
	type NotificationType,
} from "@/lib/notifications/types";
import {
	actionErrorMessage,
	type RefusalMessages,
} from "@/lib/organization-action/action-error-message";
import type { ClockingReminderType } from "@/lib/time-tracking/clocking-reminders/occasion";
import { ChatConnectionsCard } from "./chat-connections-card";
import { PushPermissionModal } from "./push-permission-modal";

const CHAT_LINK_REFUSALS = {
	chat_link_unavailable: [
		"settings.notifications.chatLinks.errors.unavailable",
		"This chat channel is not available for linking in your organization.",
	],
	chat_link_rate_limited: [
		"settings.notifications.chatLinks.errors.rateLimited",
		"Too many link code requests. Please wait a few minutes and try again.",
	],
	installation_unavailable: [
		"settings.notifications.chatLinks.errors.unavailable",
		"This chat channel is not available for linking in your organization.",
	],
	not_linked: [
		"settings.notifications.chatLinks.errors.notLinked",
		"Link your chat account with a link code first.",
	],
	credentials_missing: [
		"settings.notifications.chatLinks.errors.credentialsMissing",
		"Bot credentials are currently unavailable. Contact your administrator.",
	],
	secret_store_unavailable: [
		"settings.notifications.chatLinks.errors.secretStoreUnavailable",
		"The organization secret store is temporarily unavailable. Try again shortly.",
	],
} satisfies RefusalMessages<
	| "chat_link_unavailable"
	| "chat_link_rate_limited"
	| "installation_unavailable"
	| "not_linked"
	| "credentials_missing"
	| "secret_store_unavailable"
>;

// Group notification types by category for better UX
const NOTIFICATION_CATEGORIES = [
	{
		id: "approvals",
		titleKey: "common:notifications.preferences.categories.approvals.title",
		titleFallback: "Approvals",
		descriptionKey: "common:notifications.preferences.categories.approvals.description",
		descriptionFallback: "Notifications about approval requests and their status",
		icon: IconCheck,
		types: [
			"approval_request_submitted",
			"approval_request_approved",
			"approval_request_rejected",
			"approval_escalation_attention",
			"approval_cover_started",
			"approval_cover_return_summary",
		] as NotificationType[],
	},
	{
		id: "time",
		titleKey: "common:notifications.preferences.categories.time.title",
		titleFallback: "Time Corrections",
		descriptionKey: "common:notifications.preferences.categories.time.description",
		descriptionFallback: "Notifications about time tracking corrections",
		icon: IconClock,
		types: [
			"time_correction_submitted",
			"time_correction_approved",
			"time_correction_rejected",
			"period_submission_decided",
			"automatic_clock_out",
			"kiosk_command_refused",
			"month_closed_automatically",
			"month_close_blocked",
			"month_reopened",
			"work_balance_adjustment_recorded",
			"work_balance_adjustment_cancelled",
		] as NotificationType[],
	},
	{
		id: "absences",
		titleKey: "common:notifications.preferences.categories.absences.title",
		titleFallback: "Absences",
		descriptionKey: "common:notifications.preferences.categories.absences.description",
		descriptionFallback: "Notifications about absence requests",
		icon: IconCalendar,
		types: [
			"absence_request_submitted",
			"absence_request_approved",
			"absence_request_rejected",
			"approved_absence_cancelled",
			"absence_deputy_assigned",
			"absence_deputy_removed",
			"absence_deputy_dates_changed",
			"absence_deputy_reminder",
			"absence_deputy_unavailable",
		] as NotificationType[],
	},
	{
		id: "travelExpenses",
		titleKey: "common:notifications.preferences.categories.travelExpenses.title",
		titleFallback: "Travel Expenses",
		descriptionKey: "common:notifications.preferences.categories.travelExpenses.description",
		descriptionFallback:
			"Notifications about reimbursements and recoveries of your travel expenses",
		icon: IconReceipt,
		types: [
			"travel_expense_reimbursed",
			"travel_expense_partially_reimbursed",
			"travel_expense_recovery_recorded",
			"travel_expense_ready_for_reimbursement",
			"travel_expense_payroll_run_awaiting_confirmation",
		] as NotificationType[],
	},
	{
		id: "personnelFile",
		titleKey: "common:notifications.preferences.categories.personnelFile.title",
		titleFallback: "Personnel File",
		descriptionKey: "common:notifications.preferences.categories.personnelFile.description",
		descriptionFallback: "Notifications about documents shared with you in your personnel file",
		icon: IconFileText,
		types: [
			"personnel_file_document_shared",
			"personnel_file_employee_upload",
			"personnel_file_expiry_upcoming",
			"personnel_file_expired_today",
			"personnel_file_due_for_deletion",
			"personnel_file_document_requested",
			"personnel_file_document_request_reminder",
			"personnel_file_document_request_decided",
			"personnel_file_document_request_submitted",
			"personnel_file_document_request_overdue",
		] as NotificationType[],
	},
	{
		id: "team",
		titleKey: "common:notifications.preferences.categories.team.title",
		titleFallback: "Team",
		descriptionKey: "common:notifications.preferences.categories.team.description",
		descriptionFallback: "Notifications about team membership changes",
		icon: IconUsers,
		types: [
			"team_member_added",
			"team_member_removed",
			"employee_offboarding_review",
			"scheduled_export_paused",
			"former_employee_reports_without_manager",
			"former_employee_needs_rehire",
		] as NotificationType[],
	},
	{
		id: "security",
		titleKey: "common:notifications.preferences.categories.security.title",
		titleFallback: "Security",
		descriptionKey: "common:notifications.preferences.categories.security.description",
		descriptionFallback: "Important security notifications",
		icon: IconShield,
		types: [
			"password_changed",
			"two_factor_enabled",
			"two_factor_disabled",
			"kiosk_fob_registered",
			"personal_details_changed",
			"emergency_contacts_changed",
			"personal_data_export_ready",
			"personal_data_export_admin_exported",
		] as NotificationType[],
	},
	{
		id: "reminders",
		titleKey: "common:notifications.preferences.categories.reminders.title",
		titleFallback: "Reminders",
		descriptionKey: "common:notifications.preferences.categories.reminders.description",
		descriptionFallback: "Helpful reminders and alerts",
		icon: IconBell,
		types: [
			"birthday_reminder",
			"vacation_balance_alert",
			"missed_clock_in_reminder",
			"forgotten_clock_out_reminder",
			"break_due_reminder",
			"period_submission_reminder",
			"driving_details_missing_reminder",
			"driving_licence_reminder",
			"equipment_return_reminder",
			"equipment_usable_until_reminder",
			"driving_authorization_suspended",
			"period_submission_sent_back",
			"personal_data_export_reminder",
			"skill_expiry_upcoming",
			"skill_expired_today",
		] as NotificationType[],
	},
	{
		id: "scheduling",
		titleKey: "common:notifications.preferences.categories.scheduling.title",
		titleFallback: "Shift Scheduling",
		descriptionKey: "common:notifications.preferences.categories.scheduling.description",
		descriptionFallback: "Notifications about shift assignments and swaps",
		icon: IconCalendarEvent,
		types: [
			"schedule_published",
			"shift_assigned",
			"shift_swap_requested",
			"shift_swap_approved",
			"shift_swap_rejected",
			"shift_pickup_available",
			"shift_pickup_requested",
			"shift_pickup_approved",
			"employee_deactivation_shifts_opened",
		] as NotificationType[],
	},
];

/** Types whose labels are static `t()` calls in `getTypeLabel` (extractable with their defaults). */
type StaticallyLabelledType =
	| ClockingReminderType
	| "approved_absence_cancelled"
	| "work_balance_adjustment_recorded"
	| "work_balance_adjustment_cancelled"
	| AbsenceDeputyNotificationType
	| "absence_deputy_unavailable"
	| "approval_cover_started"
	| "approval_cover_return_summary"
	| "personal_data_export_reminder"
	| "personal_data_export_ready"
	| "personal_data_export_admin_exported"
	| "skill_expiry_upcoming"
	| "skill_expired_today"
	| "driving_licence_reminder"
	| "equipment_return_reminder"
	| "equipment_usable_until_reminder"
	| "driving_authorization_suspended"
	| "kiosk_command_refused"
	| "kiosk_fob_registered"
	| "personal_details_changed"
	| "emergency_contacts_changed"
	| "personnel_file_document_requested"
	| "personnel_file_document_request_reminder"
	| "personnel_file_document_request_decided"
	| "personnel_file_document_request_submitted"
	| "personnel_file_document_request_overdue"
	| "employee_deactivation_shifts_opened"
	| "former_employee_reports_without_manager"
	| "former_employee_needs_rehire";

// Human-readable labels for the other notification types, looked up by a computed key.
const TYPE_LABELS: Record<Exclude<NotificationType, StaticallyLabelledType>, string> = {
	organization_mfa_notice: "Required organization authentication",
	automatic_clock_out: "Automatic clock-out",
	approval_request_submitted: "Request submitted",
	approval_request_approved: "Request approved",
	approval_request_rejected: "Request rejected",
	time_correction_submitted: "Correction submitted",
	time_correction_approved: "Correction approved",
	time_correction_rejected: "Correction rejected",
	absence_request_submitted: "Request submitted",
	absence_request_approved: "Request approved",
	absence_request_rejected: "Request rejected",
	team_member_added: "Member added",
	team_member_removed: "Member removed",
	password_changed: "Password changed",
	two_factor_enabled: "2FA enabled",
	two_factor_disabled: "2FA disabled",
	birthday_reminder: "Birthday reminders",
	vacation_balance_alert: "Balance alerts",
	// Shift scheduling notifications
	schedule_published: "Schedule published",
	shift_assigned: "Shift assigned",
	shift_swap_requested: "Swap requested",
	shift_swap_approved: "Swap approved",
	shift_swap_rejected: "Swap rejected",
	shift_pickup_available: "Open shift available",
	shift_pickup_requested: "Pickup requested",
	shift_pickup_approved: "Pickup approved",
	// Project notifications
	project_budget_warning_70: "Budget 70% used",
	project_budget_warning_90: "Budget 90% used",
	project_budget_warning_100: "Budget exceeded",
	project_deadline_warning_14d: "Deadline in 14 days",
	project_deadline_warning_7d: "Deadline in 7 days",
	project_deadline_warning_1d: "Deadline in 1 day",
	project_deadline_warning_0d: "Deadline today",
	project_deadline_overdue: "Project overdue",
	// Wellness notifications
	water_reminder: "Water reminders",
	// Compliance notifications
	rest_period_warning: "Rest period warning",
	rest_period_violation: "Rest period violation",
	overtime_warning: "Overtime warning",
	overtime_violation: "Overtime violation",
	compliance_exception_requested: "Exception requested",
	compliance_exception_approved: "Exception approved",
	compliance_exception_rejected: "Exception rejected",
	compliance_exception_expired: "Exception expired",
	// Approval escalation
	approval_escalation_attention: "Escalation needs attention",
	// Employee offboarding follow-up (owners, admins and the primary manager)
	employee_offboarding_review: "Offboarding needs review",
	// Money recorded on the employee's own travel expense
	travel_expense_reimbursed: "Expense reimbursed",
	travel_expense_partially_reimbursed: "Expense partially reimbursed",
	travel_expense_recovery_recorded: "Expense recovery recorded",
	// Reimbursement work arriving for expense officers
	travel_expense_ready_for_reimbursement: "Ready for reimbursement (expense officers)",
	travel_expense_payroll_run_awaiting_confirmation:
		"Payroll run awaiting confirmation (expense officers)",
	// An employee document became visible to the employee
	personnel_file_document_shared: "Document shared with you",
	// An employee uploaded a document (officers, or owners and admins)
	personnel_file_employee_upload: "Employee uploaded a document",
	// Expiry reminders for certificates and other documents
	personnel_file_expiry_upcoming: "Document expires soon",
	personnel_file_expired_today: "Document expires today",
	// Employee documents newly due for deletion (personnel file officers)
	personnel_file_due_for_deletion: "Documents due for deletion (personnel file officers)",

	// Closed months (#762)
	month_closed_automatically: "Month closed automatically",
	month_close_blocked: "Automatic month close blocked",
	month_reopened: "Closed month reopened for your employees",
	// One-time notice to owners and admins; not listed in any preference category
	time_off_in_lieu_available: "Time off in lieu available",
	// To every owner and admin when a schedule's owner is no longer an org admin (#988)
	scheduled_export_paused: "Scheduled export paused (owners and admins)",
};

// Channel icons and labels
const CHANNEL_CONFIG: Record<
	NotificationChannel,
	{ icon: typeof IconBell; label: string; description: string }
> = {
	in_app: {
		icon: IconBell,
		label: "In-App",
		description: "Show in notification bell",
	},
	push: {
		icon: IconDeviceMobile,
		label: "Push",
		description: "Browser push notifications",
	},
	email: {
		icon: IconMail,
		label: "Email",
		description: "Send email notifications",
	},
	teams: {
		icon: IconBrandTeams,
		label: "Teams",
		description: "Microsoft Teams notifications",
	},
	telegram: {
		icon: IconBrandTelegram,
		label: "Telegram",
		description: "Telegram bot notifications",
	},
	discord: {
		icon: IconBrandDiscord,
		label: "Discord",
		description: "Discord bot notifications",
	},
	slack: {
		icon: IconBrandSlack,
		label: "Slack",
		description: "Slack bot notifications",
	},
};

function useNotificationSettingsViewModel() {
	const { t } = useTranslate();
	const {
		matrix,
		availableChannels,
		isLoading,
		updatePreference,
		isUpdating,
		refetch: retryLoad,
		isRefetching: isRetryingLoad,
	} = useNotificationPreferences();

	const chatLinks = useMemberChatLinks();

	const handleGenerateLinkCode = async (input: {
		provider: ChatInstallationProvider;
		purpose: ChatLinkProofPurpose;
		installationId?: string;
	}) => {
		try {
			const res = await chatLinks.generateLinkCodeAsync(input);
			if (!res.success) {
				toast.error(
					actionErrorMessage(t, res, CHAT_LINK_REFUSALS, [
						"settings.notifications.chatLinks.generateFailed",
						"Failed to generate link code",
					]),
				);
			}
		} catch {
			toast.error(
				t("settings.notifications.chatLinks.generateFailed", "Failed to generate link code"),
			);
		}
	};

	const handleRecheckDiscordDm = async (installationId: string) => {
		try {
			const res = await chatLinks.recheckDiscordDmAsync(installationId);
			if (!res.success) {
				toast.error(
					actionErrorMessage(t, res, CHAT_LINK_REFUSALS, [
						"settings.notifications.chatLinks.dmRecheckFailed",
						"Could not verify Discord direct messages.",
					]),
				);
				return;
			}
			if (res.data.kind === "reachable") {
				toast.success(
					t(
						"settings.notifications.chatLinks.dmVerified",
						"Discord direct message delivery is verified.",
					),
				);
				return;
			}
			toast.warning(
				res.data.code === "discord_missing_access"
					? t(
							"settings.notifications.chatLinks.hints.discordShareServer",
							"Z8 could not open a Discord DM because you do not share a server with this bot. Join a shared server with the bot, enable Direct Messages for that server, and click Verify DM delivery.",
						)
					: t(
							"settings.notifications.chatLinks.hints.discordEnableDms",
							"Discord privacy settings blocked direct messages from this bot (error 50007). Open your Discord server Privacy Settings, enable Direct Messages, ensure the bot is not blocked, and click Verify DM delivery.",
						),
			);
		} catch {
			toast.error(
				t(
					"settings.notifications.chatLinks.dmRecheckFailed",
					"Could not verify Discord direct messages.",
				),
			);
		}
	};

	const handleUnlinkChatAccount = async (
		provider: ChatInstallationProvider,
		installationId?: string,
	) => {
		try {
			const res = await chatLinks.unlinkAccountAsync({ provider, installationId });
			if (!res.success) {
				toast.error(
					actionErrorMessage(t, res, CHAT_LINK_REFUSALS, [
						"settings.notifications.chatLinks.unlinkFailed",
						"Failed to unlink chat account",
					]),
				);
				return;
			}
			toast.success(t("settings.notifications.chatLinks.unlinkedToast", "Chat account unlinked"));
		} catch {
			toast.error(
				t("settings.notifications.chatLinks.unlinkFailed", "Failed to unlink chat account"),
			);
		}
	};

	const {
		isSupported: isPushSupported,
		permission: pushPermission,
		isSubscribed: isPushSubscribed,
		subscribe: subscribeToPush,
		isLoading: isPushLoading,
		error: pushError,
	} = usePushNotifications({
		onSubscribe: () => {
			toast.success(
				t("common:notifications.preferences.push.enabledToast", "Push notifications enabled"),
				{
					description: t(
						"common:notifications.preferences.push.enabledToastDescription",
						"You will now receive browser push notifications",
					),
				},
			);
		},
		onError: (error) => {
			toast.error(
				t("common:notifications.preferences.push.errorToast", "Push notification error"),
				{
					description: error.message,
					id: "push-notification-error",
				},
			);
		},
	});

	useEffect(() => {
		if (!pushError) return;
		toast.error(t("common:notifications.preferences.push.errorToast", "Push notification error"), {
			description: pushError.message,
			id: "push-notification-error",
		});
	}, [pushError, t]);

	const visibleChannels = NOTIFICATION_CHANNELS.filter((channel) => availableChannels[channel]);
	const getChannelLabel = (channel: NotificationChannel) =>
		t(`common:notifications.preferences.channels.${channel}.label`, CHANNEL_CONFIG[channel].label);
	const getChannelDescription = (channel: NotificationChannel) =>
		t(
			`common:notifications.preferences.channels.${channel}.description`,
			CHANNEL_CONFIG[channel].description,
		);
	const getTypeLabel = (type: NotificationType) => {
		switch (type) {
			case "approved_absence_cancelled":
				return t(
					"common:notifications.content.approvedAbsenceCancelled.title",
					"Approved absence cancelled",
				);
			case "missed_clock_in_reminder":
				return t(
					"common:notifications.preferences.types.missed_clock_in_reminder",
					"Missed clock-in",
				);
			case "forgotten_clock_out_reminder":
				return t(
					"common:notifications.preferences.types.forgotten_clock_out_reminder",
					"Forgotten clock-out",
				);
			case "break_due_reminder":
				return t("common:notifications.preferences.types.break_due_reminder", "Break due");
			case "driving_licence_reminder":
				return t(
					"common:notifications.preferences.types.driving_licence_reminder",
					"Driving licence check due",
				);
			case "equipment_return_reminder":
				return t(
					"common:notifications.preferences.types.equipment_return_reminder",
					"Equipment return reminders",
				);
			case "equipment_usable_until_reminder":
				return t(
					"common:notifications.preferences.types.equipment_usable_until_reminder",
					"Equipment usable-until reminders",
				);
			// Also carries the notice that an authorization ended (no longer an intended driver, #1425).
			case "driving_authorization_suspended":
				return t(
					"common:notifications.preferences.types.driving_authorization_suspended_or_ended",
					"Driving authorization suspended or ended",
				);
			case "driving_details_missing_reminder":
				return t(
					"common:notifications.preferences.types.driving_details_missing_reminder",
					"Driving details missing",
				);
			case "kiosk_command_refused":
				return t(
					"common:notifications.preferences.types.kiosk_command_refused",
					"Kiosk clocking not recorded",
				);
			// A kiosk fob registered to you, or to a kiosk-only employee you manage (#1507).
			case "kiosk_fob_registered":
				return t(
					"common:notifications.preferences.types.kiosk_fob_registered",
					"Kiosk fob registered",
				);
			// Your bank account changed, whoever changed it (#2069); cannot be switched off.
			case "personal_details_changed":
				return t(
					"common:notifications.preferences.types.personal_details_changed",
					"Personal details changed",
				);
			// Someone else changed your emergency contacts (#2110); cannot be switched off.
			case "emergency_contacts_changed":
				return t(
					"common:notifications.preferences.types.emergency_contacts_changed",
					"Emergency contacts changed",
				);
			case "personnel_file_document_requested":
				return t(
					"common:notifications.preferences.types.personnel_file_document_requested",
					"Document requested from you",
				);
			case "personnel_file_document_request_reminder":
				return t(
					"common:notifications.preferences.types.personnel_file_document_request_reminder",
					"Requested document due soon",
				);
			case "personnel_file_document_request_decided":
				return t(
					"common:notifications.preferences.types.personnel_file_document_request_decided",
					"Document request accepted, returned or cancelled",
				);
			case "personnel_file_document_request_submitted":
				return t(
					"common:notifications.preferences.types.personnel_file_document_request_submitted",
					"Requested documents submitted (personnel file officers)",
				);
			case "personnel_file_document_request_overdue":
				return t(
					"common:notifications.preferences.types.personnel_file_document_request_overdue",
					"Document request overdue",
				);
			case "period_submission_reminder":
				return t(
					"common:notifications.preferences.types.period_submission_reminder",
					"Submit your time",
				);
			case "period_submission_sent_back":
				return t(
					"common:notifications.preferences.types.period_submission_sent_back",
					"Time sent back after a change",
				);
			case "skill_expiry_upcoming":
				return t(
					"common:notifications.preferences.types.skill_expiry_upcoming",
					"Skill expires soon",
				);
			case "skill_expired_today":
				return t(
					"common:notifications.preferences.types.skill_expired_today",
					"Skill expires today",
				);
			case "period_submission_decided":
				return t(
					"common:notifications.preferences.types.period_submission_decided",
					"Submitted time approved or rejected",
				);
			case "work_balance_adjustment_recorded":
				return t(
					"common:notifications.preferences.types.work_balance_adjustment_recorded",
					"Balance adjustment recorded",
				);
			case "work_balance_adjustment_cancelled":
				return t(
					"common:notifications.preferences.types.work_balance_adjustment_cancelled",
					"Balance adjustment cancelled",
				);
			case "absence_deputy_assigned":
				return t(
					"common:notifications.preferences.types.absence_deputy_assigned",
					"Named as absence deputy",
				);
			case "absence_deputy_removed":
				return t(
					"common:notifications.preferences.types.absence_deputy_removed",
					"No longer absence deputy",
				);
			case "absence_deputy_dates_changed":
				return t(
					"common:notifications.preferences.types.absence_deputy_dates_changed",
					"Absence deputy dates changed",
				);
			case "absence_deputy_reminder":
				return t(
					"common:notifications.preferences.types.absence_deputy_reminder",
					"Absence cover starts tomorrow",
				);
			// A deactivation opened the person's upcoming shifts (#1440).
			case "employee_deactivation_shifts_opened":
				return t(
					"common:notifications.preferences.types.employee_deactivation_shifts_opened",
					"Shifts opened by a deactivation",
				);
			// Reports kept a former manager because no current one was left (#1442).
			case "former_employee_reports_without_manager":
				return t(
					"common:notifications.preferences.types.former_employee_reports_without_manager",
					"Employees without a current manager",
				);
			// A former employee regained a membership and needs a rehire (#1672).
			case "former_employee_needs_rehire":
				return t(
					"common:notifications.preferences.types.former_employee_needs_rehire",
					"Former employees who need a rehire",
				);
			// A departed or deactivated deputy was cleared from an absence (#1014).
			case "absence_deputy_unavailable":
				return t(
					"common:notifications.preferences.types.absence_deputy_unavailable",
					"Deputy no longer available",
				);
			// Cover summaries (#1018).
			case "approval_cover_started":
				return t(
					"common:notifications.preferences.types.approval_cover_started",
					"Absence cover started",
				);
			case "approval_cover_return_summary":
				return t(
					"common:notifications.preferences.types.approval_cover_return_summary",
					"Decided by your deputy",
				);
			// Download your personal data before your departure cutoff (#1173).
			case "personal_data_export_reminder":
				return t(
					"common:notifications.preferences.types.personal_data_export_reminder",
					"Download your data before you leave",
				);
			// The requester's personal data export is ready on My data (#811).
			case "personal_data_export_ready":
				return t(
					"common:notifications.preferences.types.personal_data_export_ready",
					"Personal data export ready",
				);
			// An org admin exported the employee's personal data (#1166).
			case "personal_data_export_admin_exported":
				return t(
					"common:notifications.preferences.types.personal_data_export_admin_exported",
					"Personal data exported by an administrator",
				);
			default:
				return t(`common:notifications.preferences.types.${type}`, TYPE_LABELS[type]);
		}
	};

	const [pendingToggle, setPendingToggle] = useState<string | null>(null);
	const [showPermissionModal, setShowPermissionModal] = useState(false);

	const handleRequestPermission = async (): Promise<boolean> => {
		const success = await subscribeToPush();
		if (success) {
			setShowPermissionModal(false);
		}
		return success;
	};

	const handleToggle = async (
		type: NotificationType,
		channel: NotificationChannel,
		enabled: boolean,
	) => {
		const toggleId = `${type}-${channel}`;
		setPendingToggle(toggleId);

		// If enabling push and not subscribed, subscribe first
		if (channel === "push" && enabled && !isPushSubscribed && isPushSupported) {
			const subscribed = await subscribeToPush();
			if (!subscribed) {
				setPendingToggle(null);
				return;
			}
		}

		try {
			updatePreference(
				{ notificationType: type, channel, enabled },
				{
					onSuccess: () => {
						toast.success(
							enabled
								? t("common:notifications.preferences.enabled", "Notification enabled")
								: t("common:notifications.preferences.disabled", "Notification disabled"),
						);
					},
					onError: () => {
						toast.error(
							t("common:notifications.preferences.updateFailed", "Failed to update preference"),
						);
					},
					onSettled: () => {
						setPendingToggle(null);
					},
				},
			);
		} catch {
			setPendingToggle(null);
		}
	};

	return {
		chatLinks,
		getChannelDescription,
		getChannelLabel,
		getTypeLabel,
		handleGenerateLinkCode,
		handleRecheckDiscordDm,
		handleRequestPermission,
		handleToggle,
		handleUnlinkChatAccount,
		isLoading,
		isPushLoading,
		isPushSubscribed,
		isPushSupported,
		isRetryingLoad,
		isUpdating,
		matrix,
		pendingToggle,
		pushPermission,
		retryLoad,
		setShowPermissionModal,
		showPermissionModal,
		t,
		visibleChannels,
	};
}

function NotificationSettingsView({
	viewModel,
}: {
	viewModel: ReturnType<typeof useNotificationSettingsViewModel>;
}) {
	const {
		chatLinks,
		getChannelDescription,
		getChannelLabel,
		getTypeLabel,
		handleGenerateLinkCode,
		handleRecheckDiscordDm,
		handleRequestPermission,
		handleToggle,
		handleUnlinkChatAccount,
		isLoading,
		isPushLoading,
		isPushSubscribed,
		isPushSupported,
		isRetryingLoad,
		isUpdating,
		matrix,
		pendingToggle,
		pushPermission,
		retryLoad,
		setShowPermissionModal,
		showPermissionModal,
		t,
		visibleChannels,
	} = viewModel;

	if (isLoading) {
		return <NotificationSettingsSkeleton />;
	}

	if (!matrix) {
		return (
			<Card className="max-w-xl">
				<CardContent className="flex flex-col items-start gap-3">
					<p className="text-sm" role="alert">
						{t(
							"common:notifications.preferences.loadFailed",
							"Unable to load notification preferences",
						)}
					</p>
					<Button variant="outline" onClick={() => void retryLoad()} disabled={isRetryingLoad}>
						<IconRefresh
							className={isRetryingLoad ? "size-4 motion-safe:animate-spin" : "size-4"}
							aria-hidden="true"
						/>
						{t("common.retry", "Retry")}
					</Button>
				</CardContent>
			</Card>
		);
	}

	return (
		<div className="space-y-6">
			{/* Push notification setup card - show when supported but not subscribed */}
			{isPushSupported && !isPushSubscribed && pushPermission !== "denied" && (
				<Card layout="split" className="border-primary/30 bg-primary/5">
					<CardHeader>
						<div className="flex items-center gap-2">
							<IconDeviceMobile className="size-5 shrink-0 text-primary" aria-hidden="true" />
							<CardTitle className="text-base">
								{t(
									"common:notifications.preferences.push.enableTitle",
									"Enable Push Notifications",
								)}
							</CardTitle>
						</div>
						<CardDescription>
							{t(
								"common:notifications.preferences.push.enableDescription",
								"Get notified instantly even when you're not using the app",
							)}
						</CardDescription>
					</CardHeader>
					<CardContent>
						<Button onClick={() => setShowPermissionModal(true)} disabled={isPushLoading} size="sm">
							{isPushLoading && (
								<IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
							)}
							{t("common:notifications.preferences.push.enableButton", "Enable Push Notifications")}
						</Button>
					</CardContent>
				</Card>
			)}

			{/* Push blocked warning - show when permission is denied */}
			{isPushSupported && pushPermission === "denied" && (
				<Card layout="split" className="border-warning/40 bg-warning/5">
					<CardHeader>
						<div className="flex items-center gap-2">
							<IconExclamationCircle className="size-5 text-warning" aria-hidden="true" />
							<CardTitle className="text-base">
								{t(
									"common:notifications.preferences.push.blockedTitle",
									"Push Notifications Blocked",
								)}
							</CardTitle>
						</div>
						<CardDescription>
							{t(
								"common:notifications.preferences.push.blockedDescription",
								"Push notifications are blocked by your browser. To enable them, you need to update your browser settings.",
							)}
						</CardDescription>
					</CardHeader>
					<CardContent>
						<p className="text-sm text-muted-foreground">
							{t(
								"common:notifications.preferences.push.blockedHelp",
								"Click the lock icon in your browser's address bar and allow notifications for this site, then refresh the page.",
							)}
						</p>
					</CardContent>
				</Card>
			)}

			{/* Push enabled indicator */}
			{isPushSubscribed && (
				<div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-3">
					<IconDeviceMobile className="size-4 shrink-0 text-primary" aria-hidden="true" />
					<span className="text-sm">
						{t(
							"common:notifications.preferences.push.enabledIndicator",
							"Push notifications are enabled",
						)}
					</span>
					<Badge variant="secondary" className="ml-auto">
						<IconCheck aria-hidden="true" />
						{t("common:common.active", "Active")}
					</Badge>
				</div>
			)}

			{/* Push permission modal */}
			<PushPermissionModal
				open={showPermissionModal}
				onOpenChange={setShowPermissionModal}
				onEnable={handleRequestPermission}
				onDismiss={() => setShowPermissionModal(false)}
				isLoading={isPushLoading}
			/>

			{/* Organization-scoped employee chat connections */}
			<ChatConnectionsCard
				hasOrganizationContext={chatLinks.hasOrganizationContext}
				channels={chatLinks.channels}
				isLoading={chatLinks.isLoading}
				error={chatLinks.error}
				isRetrying={chatLinks.isRetrying}
				onRetry={() => void chatLinks.refetch()}
				generatedCodes={chatLinks.generatedCodes}
				generatingCodeKey={chatLinks.generatingCodeKey}
				onGenerateLinkCode={(input) => void handleGenerateLinkCode(input)}
				recheckingDiscordInstallationId={chatLinks.recheckingDiscordInstallationId}
				onRecheckDiscordDm={(installationId) => void handleRecheckDiscordDm(installationId)}
				unlinkingProvider={chatLinks.unlinkingProvider}
				onUnlink={(provider, installationId) =>
					void handleUnlinkChatAccount(provider, installationId)
				}
			/>

			{/* Channel legend */}
			<div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
				{visibleChannels.map((channel) => {
					const config = CHANNEL_CONFIG[channel];
					return (
						<div key={channel} className="flex items-center gap-1.5">
							<config.icon className="size-4" aria-hidden="true" />
							<span>{getChannelLabel(channel)}</span>
						</div>
					);
				})}
			</div>

			{/* Notification categories */}
			{NOTIFICATION_CATEGORIES.map((category) => (
				<Card layout="split" key={category.id}>
					<CardHeader>
						<div className="flex items-center gap-2">
							<category.icon className="size-5 text-muted-foreground" aria-hidden="true" />
							<CardTitle className="text-base">
								{t(category.titleKey, category.titleFallback)}
							</CardTitle>
						</div>
						<CardDescription>
							{t(category.descriptionKey, category.descriptionFallback)}
						</CardDescription>
					</CardHeader>
					<CardContent>
						<div className="space-y-3">
							{category.types.map((type) => (
								<div
									key={type}
									className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3 @2xl/main:flex-row @2xl/main:items-center @2xl/main:justify-between"
								>
									<span className="text-sm font-medium">{getTypeLabel(type)}</span>
									<div className="flex max-w-full flex-wrap items-center gap-3">
										{visibleChannels
											.filter(
												(channel) =>
													!isDeliveredOnlyInAppAndByEmail(type) ||
													channel === "in_app" ||
													channel === "email",
											)
											.map((channel) => {
												if (hasMandatoryEmail(type) && channel === "email") {
													return (
														<span key={channel} className="text-xs text-muted-foreground">
															{t(
																"common:notifications.preferences.mandatoryEmail",
																"Always sent by email",
															)}
														</span>
													);
												}
												if (hasMandatoryInbox(type) && channel === "in_app") {
													return (
														<span key={channel} className="text-xs text-muted-foreground">
															{t(
																"common:notifications.preferences.mandatoryInbox",
																"Always delivered to your inbox",
															)}
														</span>
													);
												}
												const isEnabled = matrix[type]?.[channel] ?? true;
												const toggleId = `${type}-${channel}`;
												const isPending = pendingToggle === toggleId;
												const config = CHANNEL_CONFIG[channel];
												const channelLabel = getChannelLabel(channel);
												const typeLabel = getTypeLabel(type);

												const isDisabled =
													isPending || isUpdating || (channel === "push" && !isPushSupported);

												return (
													<div
														key={channel}
														className="flex items-center gap-1.5"
														title={getChannelDescription(channel)}
													>
														<config.icon
															className="size-3.5 text-muted-foreground"
															aria-hidden="true"
														/>
														<Switch
															checked={isEnabled}
															onCheckedChange={(checked) => handleToggle(type, channel, checked)}
															disabled={isDisabled}
															aria-label={t(
																"common:notifications.preferences.toggleAria",
																"{channel} notifications for {type}",
																{ channel: channelLabel, type: typeLabel },
															)}
															className="data-checked:bg-primary"
														/>
													</div>
												);
											})}
									</div>
								</div>
							))}
						</div>
					</CardContent>
				</Card>
			))}
		</div>
	);
}

export function NotificationSettings() {
	const viewModel = useNotificationSettingsViewModel();
	return <NotificationSettingsView viewModel={viewModel} />;
}

function NotificationSettingsSkeleton() {
	return (
		<div className="space-y-6">
			{[1, 2, 3].map((i) => (
				<Card layout="split" key={i}>
					<CardHeader>
						<Skeleton className="h-5 w-32" />
						<Skeleton className="h-4 w-48" />
					</CardHeader>
					<CardContent>
						<div className="space-y-3">
							{[1, 2, 3].map((j) => (
								<div
									key={j}
									className="flex items-center justify-between rounded-lg border bg-muted/30 p-3"
								>
									<Skeleton className="h-4 w-24" />
									<div className="flex gap-3">
										<Skeleton className="h-5 w-10" />
										<Skeleton className="h-5 w-10" />
										<Skeleton className="h-5 w-10" />
									</div>
								</div>
							))}
						</div>
					</CardContent>
				</Card>
			))}
		</div>
	);
}
