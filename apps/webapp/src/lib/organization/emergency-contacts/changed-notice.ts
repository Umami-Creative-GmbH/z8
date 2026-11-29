import "server-only";

import type { Instant } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	forwardedNotification,
	resolveNotificationRecipients,
} from "@/lib/notifications/kiosk-only-recipients";
import { type NotificationCopy, translatedContent } from "@/lib/notifications/notification-copy";
import {
	fillNotificationTemplate,
	resolveIcuSelects,
} from "@/lib/notifications/notification-params";
import { insertInAppNotification } from "@/lib/notifications/notification-service";
import type { CreateNotificationParams } from "@/lib/notifications/types";
import {
	type PendingChangedEmail,
	recordChangedEmail,
} from "@/lib/organization/personal-details/changed-notice";
import type { EmergencyContactsChange } from "./changes";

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
): CreateNotificationParams & { type: "emergency_contacts_changed" } {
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

type Writer = Pick<DatabaseClient, "select" | "insert">;

/**
 * Records the notice inside the change's own transaction, so the change never
 * commits without it, whatever the employee's preferences: the in-app notice,
 * and the email as a pending delivery (one per change, by the personal details
 * changed-email outbox) that the caller attempts after commit and the
 * `cron:personal-details-changed-emails` sweep retries until it is sent. A
 * kiosk-only employee can be reached by no channel, so their managers get the
 * in-app notice instead and no email is recorded.
 */
export async function recordEmergencyContactsChangedNotice(
	tx: Writer,
	notice: EmergencyContactsChangedNotice,
	now: Instant,
): Promise<PendingChangedEmail | null> {
	const params = buildEmergencyContactsChangedNotice(notice);
	const client = tx as Parameters<typeof insertInAppNotification>[1];
	const recipients = await resolveNotificationRecipients(
		tx as Parameters<typeof resolveNotificationRecipients>[0],
		{ userId: params.userId, organizationId: params.organizationId },
	);
	if (recipients.kind === "forwarded") {
		// Deliberately in-app only, with no email to the managers: the spec only
		// requires telling the employee, and the forward is a courtesy so the
		// change is seen by someone (the personal details notice forwards nothing).
		for (const userId of recipients.userIds) {
			await insertInAppNotification(
				forwardedNotification(params, recipients.employee, userId),
				client,
			);
		}
		return null;
	}
	await insertInAppNotification(params, client);
	return recordChangedEmail(
		tx,
		{ employeeId: notice.employeeId, changeId: notice.changeId, notice: params },
		now,
	);
}
