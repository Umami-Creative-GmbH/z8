import "server-only";

import { createLogger } from "@/lib/logger";
import { type NotificationCopy, translatedContent } from "@/lib/notifications/notification-copy";
import {
	fillNotificationTemplate,
	resolveIcuSelects,
} from "@/lib/notifications/notification-params";
import { createNotification } from "@/lib/notifications/notification-service";
import type { CreateNotificationParams } from "@/lib/notifications/types";
import type { EmergencyContactsChange } from "./changes";

const logger = createLogger("EmergencyContactsChangedNotice");

/** The employee's own settings page, where they see and change their emergency contacts. */
export const OWN_EMERGENCY_CONTACTS_PATH = "/settings/profile";

// Each key sits next to its English default so the Tolgee extractor reads both. `changed` is
// an ICU select, so every channel renders it in the recipient's language; the stored English
// fallback picks its branch from the same default.
const changedCopy = {
	titleKey: "common:notifications.content.emergencyContactsChanged.title",
	titleDefault: "Your emergency contacts changed",
	messageKey: "common:notifications.content.emergencyContactsChanged.message",
	messageDefault:
		"{changed, select, contacts {Your emergency contacts were changed by someone else. You can see them in your profile.} phone {Your private phone number was changed by someone else. You can see it in your profile.} other {Your emergency contacts and private phone number were changed by someone else. You can see them in your profile.}} If you didn't expect this change, contact your HR team.",
} as const satisfies NotificationCopy;

export type EmergencyContactsChangedNotice = {
	organizationId: string;
	employeeId: string;
	/** The employee's user: the notice goes to them (forwarded to the managers of a kiosk-only one). */
	employeeUserId: string;
	/** The change's own UUID: one notice per change. */
	changeId: string;
	change: EmergencyContactsChange;
};

function changedKind(change: EmergencyContactsChange): "contacts" | "phone" | "both" {
	if (change.emergencyContacts && change.privatePhoneNumber) return "both";
	return change.emergencyContacts ? "contacts" : "phone";
}

/**
 * The notice that someone other than the employee changed their emergency
 * contacts or private phone number (#2110): only which kind of entry changed,
 * never a name, relationship or phone number.
 */
export function buildEmergencyContactsChangedNotice(
	notice: EmergencyContactsChangedNotice,
): CreateNotificationParams {
	const changed = changedKind(notice.change);
	const params = { changed };
	return {
		userId: notice.employeeUserId,
		organizationId: notice.organizationId,
		type: "emergency_contacts_changed",
		title: changedCopy.titleDefault,
		message: fillNotificationTemplate(
			resolveIcuSelects(changedCopy.messageDefault, params),
			params,
		),
		entityType: "employee",
		entityId: notice.employeeId,
		actionUrl: OWN_EMERGENCY_CONTACTS_PATH,
		forwardedActionUrl: `/settings/employees/${notice.employeeId}`,
		idempotencyKey: `emergency-contacts-changed:${notice.changeId}`,
		metadata: { changed, i18n: translatedContent(changedCopy, params).i18n },
	};
}

/**
 * Tells the employee, in-app and by email whatever their preferences, after the
 * change committed. The change stands whether or not the notice goes out.
 */
export async function notifyEmergencyContactsChanged(
	notice: EmergencyContactsChangedNotice,
): Promise<void> {
	try {
		await createNotification(buildEmergencyContactsChangedNotice(notice), { throwOnError: true });
	} catch (error) {
		logger.error(
			{ error, organizationId: notice.organizationId, employeeId: notice.employeeId },
			"Failed to tell the employee their emergency contacts changed",
		);
	}
}
