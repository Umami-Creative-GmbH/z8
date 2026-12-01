/**
 * Tests for notification type constants and validation
 */

import { describe, expect, it } from "vitest";
import {
	hasMandatoryEmail,
	hasMandatoryInbox,
	isChannelEnabledByDefault,
	NOTIFICATION_CHANNELS,
	NOTIFICATION_TYPES,
} from "../types";

describe("Notification Types", () => {
	describe("NOTIFICATION_TYPES", () => {
		it("contains all expected approval types", () => {
			expect(NOTIFICATION_TYPES).toContain("approval_request_submitted");
			expect(NOTIFICATION_TYPES).toContain("approval_request_approved");
			expect(NOTIFICATION_TYPES).toContain("approval_request_rejected");
		});

		it("contains all expected time correction types", () => {
			expect(NOTIFICATION_TYPES).toContain("time_correction_submitted");
			expect(NOTIFICATION_TYPES).toContain("time_correction_approved");
			expect(NOTIFICATION_TYPES).toContain("time_correction_rejected");
		});

		it("contains all expected absence types", () => {
			expect(NOTIFICATION_TYPES).toContain("absence_request_submitted");
			expect(NOTIFICATION_TYPES).toContain("absence_request_approved");
			expect(NOTIFICATION_TYPES).toContain("absence_request_rejected");
		});

		it("contains all expected team types", () => {
			expect(NOTIFICATION_TYPES).toContain("team_member_added");
			expect(NOTIFICATION_TYPES).toContain("team_member_removed");
		});

		it("contains all expected security types", () => {
			expect(NOTIFICATION_TYPES).toContain("password_changed");
			expect(NOTIFICATION_TYPES).toContain("two_factor_enabled");
			expect(NOTIFICATION_TYPES).toContain("two_factor_disabled");
		});

		it("contains all expected reminder types", () => {
			expect(NOTIFICATION_TYPES).toContain("birthday_reminder");
			expect(NOTIFICATION_TYPES).toContain("vacation_balance_alert");
			expect(NOTIFICATION_TYPES).toContain("equipment_return_reminder");
			expect(NOTIFICATION_TYPES).toContain("equipment_usable_until_reminder");
		});

		it("defaults equipment_usable_until_reminder to optional in-app and email (#2186)", () => {
			expect(hasMandatoryInbox("equipment_usable_until_reminder")).toBe(false);
			expect(hasMandatoryEmail("equipment_usable_until_reminder")).toBe(false);
			expect(isChannelEnabledByDefault("equipment_usable_until_reminder", "in_app")).toBe(true);
			expect(isChannelEnabledByDefault("equipment_usable_until_reminder", "email")).toBe(true);
			for (const channel of ["push", "teams", "telegram", "discord", "slack"] as const)
				expect(isChannelEnabledByDefault("equipment_usable_until_reminder", channel)).toBe(false);
		});

		it("has expected total count of notification types", () => {
			// Note: Total count has grown as features were added
			// This test ensures we don't accidentally remove types
			expect(NOTIFICATION_TYPES.length).toBeGreaterThanOrEqual(16);
		});

		it("is a readonly array", () => {
			// TypeScript enforces this at compile time, but we can verify it's an array
			expect(Array.isArray(NOTIFICATION_TYPES)).toBe(true);
		});
	});

	describe("NOTIFICATION_CHANNELS", () => {
		it("contains in_app channel", () => {
			expect(NOTIFICATION_CHANNELS).toContain("in_app");
		});

		it("contains push channel", () => {
			expect(NOTIFICATION_CHANNELS).toContain("push");
		});

		it("contains email channel", () => {
			expect(NOTIFICATION_CHANNELS).toContain("email");
		});

		it("contains teams channel", () => {
			expect(NOTIFICATION_CHANNELS).toContain("teams");
		});

		it("contains telegram channel", () => {
			expect(NOTIFICATION_CHANNELS).toContain("telegram");
		});

		it("contains discord channel", () => {
			expect(NOTIFICATION_CHANNELS).toContain("discord");
		});

		it("contains slack channel", () => {
			expect(NOTIFICATION_CHANNELS).toContain("slack");
		});

		it("has expected total channels", () => {
			expect(NOTIFICATION_CHANNELS.length).toBeGreaterThanOrEqual(7);
		});

		it("is a readonly array", () => {
			expect(Array.isArray(NOTIFICATION_CHANNELS)).toBe(true);
		});
	});

	describe("Type validation helpers", () => {
		it("can check if a string is a valid notification type", () => {
			const validType = "approval_request_submitted";
			const invalidType = "invalid_type";

			expect(NOTIFICATION_TYPES.includes(validType as never)).toBe(true);
			expect(NOTIFICATION_TYPES.includes(invalidType as never)).toBe(false);
		});

		it("can check if a string is a valid notification channel", () => {
			const validChannel = "in_app";
			const invalidChannel = "sms";

			expect(NOTIFICATION_CHANNELS.includes(validChannel as never)).toBe(true);
			expect(NOTIFICATION_CHANNELS.includes(invalidChannel as never)).toBe(false);
		});
	});
});
