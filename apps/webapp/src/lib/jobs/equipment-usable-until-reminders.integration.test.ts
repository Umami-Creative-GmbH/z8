/**
 * #2186 (spec #2179): staff-only usable-until reminders on individually identified
 * equipment items. Fires at exactly 30 calendar days before and on `usable_until_date`
 * in the organization's timezone, with no backfill, strict authority routing, per-user
 * preference and channel availability checks, and nonpersonal item-level dedup.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseInstant } from "@/lib/datetime/temporal-core";
import type { SendEmailParams } from "@/lib/email/email-service";
import { createDepartureCommands } from "@/lib/employee-lifecycle/commands";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";

const harness = vi.hoisted(() => ({
	userId: "",
	organizationId: "",
	now: "2026-03-01T12:00:00Z",
	mail: vi.fn(async (_message: SendEmailParams) => ({ success: true })),
	transport: "smtp",
}));
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/headers", async () =>
	(await import("@/test/integration-harness")).nextHeaders(),
);
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () => ({
				user: { id: harness.userId, role: "user" },
				session: {
					id: `session-${harness.userId}`,
					userId: harness.userId,
					activeOrganizationId: harness.organizationId,
				},
			}),
		},
	},
}));
vi.mock("@/lib/email/email-service", async (original) => ({
	...(await (
		await import("@/test/integration-harness")
	).emailService(original)),
	getTransportName: async () => harness.transport,
	sendEmail: harness.mail,
}));
vi.mock("@/lib/app-url", () => ({
	getOrganizationBaseUrl: async () => "https://z8.test",
}));
vi.mock("@/lib/datetime/temporal-core", async (original) => {
	const actual =
		await original<typeof import("@/lib/datetime/temporal-core")>();
	return {
		...actual,
		systemClock: { nowInstant: () => actual.parseInstant(harness.now) },
	};
});

const actions = await import("@/lib/organization/equipment/actions");
const { runEquipmentRemindersJob } = await import("./equipment-reminders");
const { getUserNotifications } = await import(
	"@/lib/notifications/notification-service"
);

let fixture: LifecycleDatabaseFixture;
let holderUserId: string;
let helmetTypeId: string;

beforeEach(async () => {
	fixture = await createLifecycleDatabaseFixture();
	harness.organizationId = fixture.organizationId;
	harness.userId = fixture.ownerUserId;
	harness.now = "2026-03-01T12:00:00Z";
	harness.transport = "smtp";
	harness.mail.mockReset().mockResolvedValue({ success: true });
	await fixture.pool.query(
		"update organization set timezone='Europe/Berlin', equipment_enabled=true where id=$1",
		[fixture.organizationId],
	);
	holderUserId = (
		await fixture.pool.query("select user_id from employee where id=$1", [
			fixture.employeeId,
		])
	).rows[0].user_id;
	await setup({
		kind: "configure_policy",
		retentionMonths: 24,
		expectedRevision: 0,
	});
	helmetTypeId = (
		await setup({
			kind: "create_type",
			name: "Safety Helmet",
			trackingMode: "individual",
			defaultReturnRequired: true,
		})
	).id;
});
afterEach(async () => {
	await fixture?.close();
});

async function setup(input: Record<string, unknown>) {
	const result = await actions.changeEquipmentSetup({
		requestId: crypto.randomUUID(),
		...input,
	});
	if (!result.success || !result.data.ok)
		throw new Error(JSON.stringify(result));
	return result.data;
}

async function change(input: Record<string, unknown>) {
	const result = await actions.changeEquipment({
		requestId: crypto.randomUUID(),
		...input,
	});
	if (!result.success || !result.data.ok)
		throw new Error(JSON.stringify(result));
	return result.data;
}

async function registerItem(
	identifier: string,
	usableUntilDate?: string | null,
) {
	return setup({
		kind: "register_item",
		typeId: helmetTypeId,
		identifier,
		...(usableUntilDate ? { usableUntilDate } : {}),
	});
}

async function issueItem(itemId: string, employeeId = fixture.employeeId) {
	return change({
		kind: "issue_individual",
		itemId,
		employeeId,
		expectedRevision: 1,
		actualDate: "2026-03-01",
		condition: "good",
		returnRequired: true,
	});
}

async function grant(officerId: string, extra: Record<string, unknown> = {}) {
	const result = await actions.changeEquipmentOfficerGrant({
		kind: "set_officer_grant",
		requestId: crypto.randomUUID(),
		employeeId: officerId,
		expectedRevision: 0,
		scope: "selected",
		teamIds: [],
		employeeIds: [fixture.employeeId],
		...extra,
	});
	if (!result.success || !result.data.ok)
		throw new Error(JSON.stringify(result));
	return result.data;
}

async function preference(userId: string, channel: string, enabled: boolean) {
	await fixture.pool.query(
		"insert into notification_preference(user_id,notification_type,channel,enabled,updated_at) values($1,'equipment_usable_until_reminder',$2,$3,now()) on conflict(user_id,notification_type,channel) do update set enabled=excluded.enabled",
		[userId, channel, enabled],
	);
}

async function inbox(userId: string) {
	return (
		await getUserNotifications(userId, fixture.organizationId, { limit: 100 })
	).notifications.filter((n) => n.type === "equipment_usable_until_reminder");
}

function departures() {
	return createDepartureCommands({
		db: fixture.db,
		clock: { nowInstant: () => parseInstant(harness.now) },
		clockOut: { close: async () => ({ kind: "not_running" }) },
	});
}

const actor = () => ({
	organizationId: fixture.organizationId,
	userId: fixture.ownerUserId,
});

it("fires at exactly 30 days before and on usable_until_date across DST/local midnight without backfill or duplicates", async () => {
	// 2026-04-28: 30 calendar days before is 2026-03-29 (DST spring-forward day in Europe/Berlin).
	const item = await registerItem("HLM-01", "2026-04-28");
	// Missed-day item: 29 days before on 2026-03-28 and 2 days past on 2026-04-28 -> must never backfill.
	await registerItem("HLM-MISSED", "2026-04-26");
	// Undated item -> must never fire.
	await registerItem("HLM-UNDATED", null);

	harness.now = "2026-03-28T22:59:59Z"; // 2026-03-28 in Berlin (31 days before)
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(0);
	expect(harness.mail).not.toHaveBeenCalled();

	harness.now = "2026-03-28T23:00:00Z"; // 2026-03-29 00:00 CET in Berlin (30 days before)
	await Promise.all([runEquipmentRemindersJob(), runEquipmentRemindersJob()]);
	const firstNotices = await inbox(fixture.ownerUserId);
	expect(firstNotices).toMatchObject([
		{
			type: "equipment_usable_until_reminder",
			entityType: "equipment_item",
			entityId: item.id,
			actionUrl: `/equipment/items/${item.id}`,
		},
	]);
	expect(firstNotices[0]?.message).toContain("HLM-01");
	expect(firstNotices[0]?.message).toContain("30 days");
	expect(harness.mail).toHaveBeenCalledTimes(1);
	expect(harness.mail.mock.calls[0]?.[0].to).toBe(
		`${fixture.ownerUserId}@lifecycle.test`,
	);
	expect(harness.mail.mock.calls[0]?.[0].html).toContain(
		`href="https://z8.test/equipment/items/${item.id}"`,
	);

	// Repeat run on the same day does not duplicate.
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(1);
	expect(harness.mail).toHaveBeenCalledTimes(1);

	// 2026-04-27 23:59:59 CEST (1 day before) -> silent.
	harness.now = "2026-04-27T21:59:59Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(1);

	// 2026-04-28 00:00:00 CEST (on_date) -> fires once.
	harness.now = "2026-04-27T22:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(2);
	expect(harness.mail).toHaveBeenCalledTimes(2);

	// Day after expiry -> silent (no backfill).
	harness.now = "2026-04-29T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(2);
	expect(harness.mail).toHaveBeenCalledTimes(2);
	expect(await inbox(holderUserId)).toHaveLength(0);
});

it("skips archived and retired items while still notifying on active unavailable items", async () => {
	const archived = await registerItem("HLM-ARCH", "2026-04-28");
	const retired = await registerItem("HLM-RET", "2026-04-28");
	const unavailable = await registerItem("HLM-UNAVAIL", "2026-04-28");

	await setup({ kind: "archive_item", id: archived.id, expectedRevision: 1 });
	await change({ kind: "retire_item", itemId: retired.id, expectedRevision: 1 });
	await fixture.pool.query(
		"update equipment_item set status='unavailable' where id=$1",
		[unavailable.id],
	);

	harness.now = "2026-03-29T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toMatchObject([
		{ entityId: unavailable.id },
	]);
	expect(harness.mail).toHaveBeenCalledTimes(1);
});

it("routes held items to covering officers with owner/admin fallback, preserves captured former-team coverage, excludes managers/revoked/former officers, and never notifies holders", async () => {
	const item = await registerItem("HLM-HELD", "2026-04-28");
	await issueItem(item.id, fixture.employeeId);

	const teamId = crypto.randomUUID();
	await fixture.pool.query(
		"insert into team(id,organization_id,name,updated_at) values($1,$2,'Field team',now())",
		[teamId, fixture.organizationId],
	);
	await fixture.pool.query("update employee set team_id=$1 where id=$2", [
		teamId,
		fixture.employeeId,
	]);
	await fixture.pool.query(
		"insert into team_membership(organization_id,team_id,employee_id) values($1,$2,$3)",
		[fixture.organizationId, teamId, fixture.employeeId],
	);

	const coveringOfficer = await fixture.seedEmployee();
	const nonCoveringOfficer = await fixture.seedEmployee();
	const revokedOfficer = await fixture.seedEmployee();
	const formerOfficer = await fixture.seedEmployee();
	const managerWithoutGrant = await fixture.seedEmployee();
	await fixture.pool.query("update employee set role='manager' where id=$1", [
		managerWithoutGrant.employeeId,
	]);

	await grant(coveringOfficer.employeeId, { employeeIds: [], teamIds: [teamId] });
	await grant(nonCoveringOfficer.employeeId, {
		employeeIds: [nonCoveringOfficer.employeeId],
		teamIds: [],
	});
	await grant(revokedOfficer.employeeId, { scope: "all", employeeIds: [], teamIds: [] });
	await actions.changeEquipmentOfficerGrant({
		kind: "revoke_officer_grant",
		requestId: crypto.randomUUID(),
		employeeId: revokedOfficer.employeeId,
		expectedRevision: 1,
	});
	await grant(formerOfficer.employeeId, { scope: "all", employeeIds: [], teamIds: [] });
	await departures().offboardNow(actor(), {
		employeeId: formerOfficer.employeeId,
		requestId: crypto.randomUUID(),
		replacementEmployeeId: null,
		acknowledgeUnassignedDuties: false,
	});

	// 30_days_before: only the covering team officer is notified.
	harness.now = "2026-03-29T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(coveringOfficer.userId)).toHaveLength(1);
	for (const excluded of [
		holderUserId,
		fixture.ownerUserId,
		nonCoveringOfficer.userId,
		revokedOfficer.userId,
		formerOfficer.userId,
		managerWithoutGrant.userId,
	])
		expect(await inbox(excluded)).toHaveLength(0);
	expect(harness.mail.mock.calls.map(([m]) => m.to)).toEqual([
		`${coveringOfficer.userId}@lifecycle.test`,
	]);

	// Offboard the holder: captured former-team scope keeps the team officer covering on_date.
	harness.now = "2026-04-10T12:00:00Z";
	await departures().offboardNow(actor(), {
		employeeId: fixture.employeeId,
		requestId: crypto.randomUUID(),
		replacementEmployeeId: null,
		acknowledgeUnassignedDuties: false,
	});
	harness.now = "2026-04-28T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(coveringOfficer.userId)).toHaveLength(2);
	expect(await inbox(holderUserId)).toHaveLength(0);
	expect(await inbox(fixture.ownerUserId)).toHaveLength(0);

	// Revoke the covering officer and extend usableUntilDate: falls back to accessible owner/admin (excluding inactive owner).
	const activeOwner = await fixture.seedEmployee({ role: "owner" });
	const activeAdmin = await fixture.seedEmployee({ role: "admin" });
	await actions.changeEquipmentOfficerGrant({
		kind: "revoke_officer_grant",
		requestId: crypto.randomUUID(),
		employeeId: coveringOfficer.employeeId,
		expectedRevision: 1,
	});
	await fixture.pool.query("update employee set is_active=false where id=$1", [
		fixture.ownerEmployeeId,
	]);
	harness.userId = activeAdmin.userId;
	expect(
		await actions.updateEquipmentItem({
			kind: "update_item",
			requestId: crypto.randomUUID(),
			itemId: item.id,
			expectedRevision: 2,
			typeId: helmetTypeId,
			identifier: "HLM-HELD",
			serialNumber: "",
			usableUntilDate: "2026-06-01",
			reason: "Inspection extended usability",
		}),
	).toMatchObject({ success: true, data: { ok: true } });

	harness.now = "2026-05-02T12:00:00Z"; // 30 days before 2026-06-01
	await runEquipmentRemindersJob();
	expect(await inbox(activeOwner.userId)).toHaveLength(1);
	expect(await inbox(activeAdmin.userId)).toHaveLength(1);
	expect(await inbox(fixture.ownerUserId)).toHaveLength(0);
	expect(await inbox(coveringOfficer.userId)).toHaveLength(2);
	expect(await inbox(holderUserId)).toHaveLength(0);
});

it("routes unheld and anonymously held items to whole-organization officers, falling back to accessible owners/admins", async () => {
	const unheld = await registerItem("HLM-UNHELD", "2026-04-28");
	const anonymousHeld = await registerItem("HLM-ANON", "2026-04-28");
	await fixture.pool.query(
		"update equipment_item set in_custody=true where id=$1",
		[anonymousHeld.id],
	);

	const scopedOfficer = await fixture.seedEmployee();
	const wholeOrgOfficer = await fixture.seedEmployee();
	await grant(scopedOfficer.employeeId, {
		scope: "selected",
		employeeIds: [fixture.employeeId],
		teamIds: [],
	});
	// Even if an owner has a selected officer grant, that must not act as a whole-org officer grant.
	await grant(fixture.ownerEmployeeId, {
		scope: "selected",
		employeeIds: [fixture.employeeId],
		teamIds: [],
	});
	await grant(wholeOrgOfficer.employeeId, {
		scope: "all",
		employeeIds: [],
		teamIds: [],
	});

	// 30_days_before: whole-org officer gets both; scoped officer and owner do not.
	harness.now = "2026-03-29T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(
		(await inbox(wholeOrgOfficer.userId)).map((n) => n.entityId).sort(),
	).toEqual([anonymousHeld.id, unheld.id].sort());
	expect(await inbox(scopedOfficer.userId)).toHaveLength(0);
	expect(await inbox(fixture.ownerUserId)).toHaveLength(0);

	// Revoke whole-org officer -> on_date falls back to accessible owner, still excluding scoped officer.
	await actions.changeEquipmentOfficerGrant({
		kind: "revoke_officer_grant",
		requestId: crypto.randomUUID(),
		employeeId: wholeOrgOfficer.employeeId,
		expectedRevision: 1,
	});
	harness.now = "2026-04-28T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(
		(await inbox(fixture.ownerUserId)).map((n) => n.entityId).sort(),
	).toEqual([anonymousHeld.id, unheld.id].sort());
	expect(await inbox(scopedOfficer.userId)).toHaveLength(0);
	expect(await inbox(wholeOrgOfficer.userId)).toHaveLength(2);
});

it("schedules fresh occasions when usable_until_date is corrected via #2183 and obsoletes stale pending rows", async () => {
	const item = await registerItem("HLM-EDIT", "2026-04-28");

	// Fire 30_days_before for 2026-04-28.
	harness.now = "2026-03-29T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(1);
	expect(harness.mail).toHaveBeenCalledTimes(1);

	// Seed a pending delivery for the old on_date and a foreign-org recipient to verify obsolete recheck.
	const foreignOrg = await fixture.createOrganization();
	const outsider = await fixture.seedEmployee({
		organizationId: foreignOrg,
		role: "owner",
	});
	await fixture.pool.query(
		`insert into equipment_usable_until_reminder_delivery(organization_id,item_id,usable_until_date,timezone,occasion,recipient_user_id,channel,created_at) values
		($1,$2,'2026-04-28','Europe/Berlin','on_date',$3,'email','2026-03-29T12:00:00Z'),
		($1,$2,'2026-05-15','Europe/Berlin','30_days_before',$4,'in_app','2026-03-29T12:00:00Z')`,
		[fixture.organizationId, item.id, fixture.ownerUserId, outsider.userId],
	);

	// Correct usable_until_date to 2026-05-15.
	expect(
		await actions.updateEquipmentItem({
			kind: "update_item",
			requestId: crypto.randomUUID(),
			itemId: item.id,
			expectedRevision: 1,
			typeId: helmetTypeId,
			identifier: "HLM-EDIT",
			serialNumber: "",
			usableUntilDate: "2026-05-15",
			reason: "Recertified until mid-May",
		}),
	).toMatchObject({ success: true, data: { ok: true } });

	// 2026-04-15 is 30 days before 2026-05-15 -> fresh reminder fires; old pending & foreign pending become obsolete.
	harness.now = "2026-04-15T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(2);
	expect(await inbox(outsider.userId)).toHaveLength(0);
	expect(harness.mail).toHaveBeenCalledTimes(2);
	const obsoleteRows = await fixture.pool.query(
		"select usable_until_date::text as d, recipient_user_id as r, state from equipment_usable_until_reminder_delivery where item_id=$1 and state='obsolete' order by usable_until_date",
		[item.id],
	);
	expect(obsoleteRows.rows).toEqual([
		{ d: "2026-04-28", r: fixture.ownerUserId, state: "obsolete" },
		{ d: "2026-05-15", r: outsider.userId, state: "obsolete" },
	]);

	// Old on_date (2026-04-28) does not fire.
	harness.now = "2026-04-28T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(2);
	expect(harness.mail).toHaveBeenCalledTimes(2);

	// New on_date (2026-05-15) fires once.
	harness.now = "2026-05-15T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(3);
	expect(harness.mail).toHaveBeenCalledTimes(3);
});

it("honors per-channel preferences, recipient language, channel availability, ambiguous failure, and equipment_enabled switch", async () => {
	await registerItem("HLM-PREF", "2026-04-28");
	await fixture.pool.query(
		"insert into user_settings(user_id,locale,updated_at) values($1,'de',now())",
		[fixture.ownerUserId],
	);

	// Feature switch off: nothing sends.
	await fixture.pool.query(
		"update organization set equipment_enabled=false where id=$1",
		[fixture.organizationId],
	);
	harness.now = "2026-03-29T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(0);
	expect(harness.mail).not.toHaveBeenCalled();

	// Re-enable on the same day with in_app disabled -> email sends in German, inbox stays empty.
	await fixture.pool.query(
		"update organization set equipment_enabled=true where id=$1",
		[fixture.organizationId],
	);
	await preference(fixture.ownerUserId, "in_app", false);
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(0);
	expect(harness.mail).toHaveBeenCalledTimes(1);
	expect(harness.mail.mock.calls[0]?.[0].html).toContain('lang="de"');
	expect(harness.mail.mock.calls[0]?.[0].html).toContain("28. Apr. 2026");

	// On on_date: re-enable in_app, disable email -> inbox gets 1, no extra email.
	await preference(fixture.ownerUserId, "in_app", true);
	await preference(fixture.ownerUserId, "email", false);
	harness.now = "2026-04-28T12:00:00Z";
	await runEquipmentRemindersJob();
	expect(await inbox(fixture.ownerUserId)).toHaveLength(1);
	expect(harness.mail).toHaveBeenCalledTimes(1);

	// Unavailable email transport and ambiguous transport failure on fresh items.
	const unavailableTransportItem = await registerItem("HLM-CONSOLE", "2026-05-28");
	await preference(fixture.ownerUserId, "email", true);
	harness.transport = "console";
	harness.now = "2026-04-28T12:00:00Z"; // 30 days before 2026-05-28
	await runEquipmentRemindersJob();
	expect(
		(await inbox(fixture.ownerUserId)).some(
			(n) => n.entityId === unavailableTransportItem.id,
		),
	).toBe(true);
	expect(harness.mail).toHaveBeenCalledTimes(1);

	const failingMailItem = await registerItem("HLM-FAIL", "2026-05-28");
	harness.transport = "smtp";
	harness.mail.mockRejectedValueOnce(new Error("SMTP connection dropped"));
	expect(await runEquipmentRemindersJob()).toMatchObject({
		inAppCreated: 1,
		externalFailed: 1,
	});
	// Retry does not resend the ambiguous attempt.
	await runEquipmentRemindersJob();
	expect(
		(await inbox(fixture.ownerUserId)).filter(
			(n) => n.entityId === failingMailItem.id,
		),
	).toHaveLength(1);
	expect(harness.mail).toHaveBeenCalledTimes(2);
});

it("excludes the current holder even when they are the sole covering officer or an administrator, falling back to another administrator and obsoleting pending holder deliveries", async () => {
	// Case 1: holder is the sole covering officer -> excluded from officers, falls back to accessible owner.
	const officerHolder = await fixture.seedEmployee();
	await grant(officerHolder.employeeId, {
		scope: "selected",
		employeeIds: [officerHolder.employeeId],
		teamIds: [],
	});
	const officerHeldItem = await registerItem("HLM-OFF-HOLD", "2026-04-28");
	await issueItem(officerHeldItem.id, officerHolder.employeeId);
	// Seed a pending delivery for the holder to confirm the locked recheck obsoletes it.
	await fixture.pool.query(
		`insert into equipment_usable_until_reminder_delivery(organization_id,item_id,usable_until_date,timezone,occasion,recipient_user_id,channel,created_at)
		values($1,$2,'2026-04-28','Europe/Berlin','30_days_before',$3,'in_app','2026-03-29T00:00:00Z')`,
		[fixture.organizationId, officerHeldItem.id, officerHolder.userId],
	);

	// Case 2: holder is an administrator (owner) with no covering officer -> excluded from fallback; another admin receives it.
	const otherAdmin = await fixture.seedEmployee({ role: "admin" });
	const ownerHeldItem = await registerItem("HLM-ADM-HOLD", "2026-04-28");
	await issueItem(ownerHeldItem.id, fixture.ownerEmployeeId);
	await fixture.pool.query(
		`insert into equipment_usable_until_reminder_delivery(organization_id,item_id,usable_until_date,timezone,occasion,recipient_user_id,channel,created_at)
		values($1,$2,'2026-04-28','Europe/Berlin','30_days_before',$3,'email','2026-03-29T00:00:00Z')`,
		[fixture.organizationId, ownerHeldItem.id, fixture.ownerUserId],
	);

	harness.now = "2026-03-29T12:00:00Z";
	await runEquipmentRemindersJob();

	// Officer-holder receives nothing; both non-holding administrators receive the fallback notice for officerHeldItem.
	expect(await inbox(officerHolder.userId)).toHaveLength(0);
	expect(
		(await inbox(fixture.ownerUserId)).map((n) => n.entityId),
	).toEqual([officerHeldItem.id]);
	// Admin-holder does not receive ownerHeldItem; otherAdmin receives both officerHeldItem and ownerHeldItem.
	expect(
		(await inbox(otherAdmin.userId)).map((n) => n.entityId).sort(),
	).toEqual([officerHeldItem.id, ownerHeldItem.id].sort());
	expect(harness.mail.mock.calls.map(([m]) => m.to).sort()).toEqual(
		[
			`${fixture.ownerUserId}@lifecycle.test`,
			`${otherAdmin.userId}@lifecycle.test`,
			`${otherAdmin.userId}@lifecycle.test`,
		].sort(),
	);

	// Both pre-seeded pending deliveries to the respective holders transitioned to obsolete.
	const obsoleteRows = await fixture.pool.query(
		`select item_id, recipient_user_id, state from equipment_usable_until_reminder_delivery
		where organization_id=$1 and ((item_id=$2 and recipient_user_id=$3) or (item_id=$4 and recipient_user_id=$5))
		order by item_id`,
		[
			fixture.organizationId,
			officerHeldItem.id,
			officerHolder.userId,
			ownerHeldItem.id,
			fixture.ownerUserId,
		],
	);
	expect(obsoleteRows.rows).toEqual(
		expect.arrayContaining([
			{
				item_id: officerHeldItem.id,
				recipient_user_id: officerHolder.userId,
				state: "obsolete",
			},
			{
				item_id: ownerHeldItem.id,
				recipient_user_id: fixture.ownerUserId,
				state: "obsolete",
			},
		]),
	);
	expect(obsoleteRows.rows).toHaveLength(2);
});
