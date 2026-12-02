/* @vitest-environment jsdom */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationSettings } from "@/components/notifications/notification-settings";
import { useMemberChatLinks } from "@/hooks/use-member-chat-links";
import { useNotificationPreferences } from "@/hooks/use-notification-preferences";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import {
	NOTIFICATION_CHANNELS,
	NOTIFICATION_TYPES,
	type NotificationChannel,
	type NotificationType,
} from "@/lib/notifications/types";

vi.mock("@/hooks/use-member-chat-links", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/hooks/use-member-chat-links")>();
	return {
		...actual,
		useMemberChatLinks: vi.fn(),
	};
});

vi.mock("@/hooks/use-notification-preferences", () => ({
	useNotificationPreferences: vi.fn(),
}));

vi.mock("@/hooks/use-push-notifications", () => ({
	usePushNotifications: vi.fn(),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string, params?: Record<string, string>) =>
			Object.entries(params ?? {}).reduce(
				(text, [key, value]) => text.replace(`{${key}}`, value),
				fallback,
			),
	}),
}));

const useMemberChatLinksMock = vi.mocked(useMemberChatLinks);
const useNotificationPreferencesMock = vi.mocked(useNotificationPreferences);
const usePushNotificationsMock = vi.mocked(usePushNotifications);

const matrix = Object.fromEntries(
	NOTIFICATION_TYPES.map((type) => [
		type,
		Object.fromEntries(NOTIFICATION_CHANNELS.map((channel) => [channel, true])),
	]),
) as Record<NotificationType, Record<NotificationChannel, boolean>>;

function mockNotificationPreferences(
	availableChannels: Record<NotificationChannel, boolean>,
	overrides: Partial<ReturnType<typeof useNotificationPreferences>> = {},
) {
	useNotificationPreferencesMock.mockReturnValue({
		preferences: [],
		matrix,
		availableChannels,
		isLoading: false,
		error: null,
		refetch: vi.fn(),
		isRefetching: false,
		updatePreference: vi.fn(),
		updatePreferenceAsync: vi.fn(),
		isUpdating: false,
		bulkUpdatePreferences: vi.fn(),
		bulkUpdatePreferencesAsync: vi.fn(),
		isBulkUpdating: false,
		...overrides,
	});
}

describe("NotificationSettings", () => {
	it("offers optional equipment return reminders with independent available channel switches", () => {
		render(<NotificationSettings />);
		for (const channel of ["In-App", "Email", "Push"])
			expect(
				screen.getByLabelText(`${channel} notifications for Equipment return reminders`),
			).toBeTruthy();
		expect(
			screen.queryByLabelText("Slack notifications for Equipment return reminders"),
		).toBeNull();
	});
	it("offers optional equipment usable-until reminders with independent available channel switches (#2186)", () => {
		render(<NotificationSettings />);
		for (const channel of ["In-App", "Email", "Push"])
			expect(
				screen.getByLabelText(`${channel} notifications for Equipment usable-until reminders`),
			).toBeTruthy();
		expect(
			screen.queryByLabelText("Slack notifications for Equipment usable-until reminders"),
		).toBeNull();
	});
	it("explains mandatory automatic clock-out inbox delivery without a disable switch", () => {
		render(<NotificationSettings />);
		const row = screen.getByText("Automatic clock-out").parentElement as HTMLElement;
		expect(within(row).getByText("Always delivered to your inbox")).toBeTruthy();
		expect(screen.queryByLabelText("In-App notifications for Automatic clock-out")).toBeNull();
		expect(screen.getByLabelText("Email notifications for Automatic clock-out")).toBeTruthy();
	});
	beforeEach(() => {
		vi.clearAllMocks();

		useMemberChatLinksMock.mockReturnValue({
			hasOrganizationContext: false,
			channels: [],
			isLoading: false,
			error: null,
			refetch: vi.fn(),
			isRetrying: false,
			generatedCodes: {},
			generatingCodeKey: null,
			generateLinkCodeAsync: vi.fn(),
			recheckingDiscordInstallationId: null,
			recheckDiscordDmAsync: vi.fn(),
			unlinkAccountAsync: vi.fn(),
			unlinkingProvider: null,
		});

		usePushNotificationsMock.mockReturnValue({
			isSupported: true,
			permission: "granted",
			isSubscribed: true,
			subscribe: vi.fn(),
			unsubscribe: vi.fn(),
			requestPermission: vi.fn(),
			registration: null,
			isLoading: false,
			error: null,
		});

		mockNotificationPreferences({
			in_app: true,
			push: true,
			email: true,
			teams: false,
			telegram: false,
			discord: false,
			slack: false,
		});
	});

	it.each([
		"Personal details changed",
		"Emergency contacts changed",
	])("shows only the inbox and email for %s, the channels it is always delivered on", (label) => {
		mockNotificationPreferences({
			in_app: true,
			push: true,
			email: true,
			teams: true,
			telegram: true,
			discord: true,
			slack: true,
		});
		render(<NotificationSettings />);

		const row = screen.getByText(label).parentElement as HTMLElement;
		expect(within(row).getByText("Always delivered to your inbox")).toBeTruthy();
		expect(within(row).getByText("Always sent by email")).toBeTruthy();
		expect(within(row).queryAllByRole("switch")).toHaveLength(0);
	});

	it("retries a failed preferences load in place", () => {
		const refetch = vi.fn();
		mockNotificationPreferences(
			{
				in_app: true,
				push: true,
				email: true,
				teams: false,
				telegram: false,
				discord: false,
				slack: false,
			},
			{ matrix: null, error: new Error("load failed"), refetch },
		);
		render(<NotificationSettings />);
		expect(screen.getByRole("alert").textContent).toContain(
			"Unable to load notification preferences",
		);
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(refetch).toHaveBeenCalledOnce();
	});

	it("offers separate channel switches for approved absence cancellations", () => {
		render(<NotificationSettings />);
		for (const channel of ["In-App", "Push", "Email"]) {
			expect(
				screen.getByLabelText(`${channel} notifications for Approved absence cancelled`),
			).toBeTruthy();
			expect(
				screen.getAllByLabelText(`${channel} notifications for Request approved`).length,
			).toBeGreaterThan(0);
		}
	});
	it("renders controls only for available notification channels", () => {
		render(<NotificationSettings />);

		expect(screen.getByText("In-App")).toBeTruthy();
		expect(screen.getByText("Push")).toBeTruthy();
		expect(screen.getByText("Email")).toBeTruthy();
		expect(screen.queryByText("Slack")).toBeNull();
		expect(screen.queryByLabelText("Slack notifications for Request submitted")).toBeNull();
	});

	it("always renders baseline channel switches", () => {
		mockNotificationPreferences({
			in_app: true,
			push: true,
			email: true,
			teams: false,
			telegram: false,
			discord: false,
			slack: false,
		});

		render(<NotificationSettings />);

		expect(screen.getAllByLabelText("In-App notifications for Request submitted")).toHaveLength(2);
		expect(screen.getAllByLabelText("Push notifications for Request submitted")).toHaveLength(2);
		expect(screen.getAllByLabelText("Email notifications for Request submitted")).toHaveLength(2);
	});

	it("renders configured third-party channel switches", () => {
		mockNotificationPreferences({
			in_app: true,
			push: true,
			email: true,
			teams: true,
			telegram: true,
			discord: true,
			slack: true,
		});

		render(<NotificationSettings />);

		expect(screen.getAllByLabelText("Teams notifications for Request submitted")).toHaveLength(2);
		expect(screen.getAllByLabelText("Telegram notifications for Request submitted")).toHaveLength(
			2,
		);
		expect(screen.getAllByLabelText("Discord notifications for Request submitted")).toHaveLength(2);
		expect(screen.getAllByLabelText("Slack notifications for Request submitted")).toHaveLength(2);
	});

	it("lets an employee switch individual channels of clocking reminders", () => {
		render(<NotificationSettings />);

		for (const label of ["Missed clock-in", "Forgotten clock-out", "Break due"]) {
			expect(screen.getByLabelText(`In-App notifications for ${label}`)).toBeTruthy();
			expect(screen.getByLabelText(`Push notifications for ${label}`)).toBeTruthy();
			expect(screen.getByLabelText(`Email notifications for ${label}`)).toBeTruthy();
		}
	});

	it("lets a deputy switch the channels of each deputy notification (#1013)", () => {
		render(<NotificationSettings />);

		for (const label of [
			"Named as absence deputy",
			"No longer absence deputy",
			"Absence deputy dates changed",
			"Absence cover starts tomorrow",
		]) {
			expect(screen.getByLabelText(`In-App notifications for ${label}`)).toBeTruthy();
			expect(screen.getByLabelText(`Push notifications for ${label}`)).toBeTruthy();
			expect(screen.getByLabelText(`Email notifications for ${label}`)).toBeTruthy();
		}
	});

	it("lets employees and managers switch the channels of skill expiry reminders (#1143)", () => {
		render(<NotificationSettings />);

		for (const label of ["Skill expires soon", "Skill expires today"]) {
			expect(screen.getByLabelText(`In-App notifications for ${label}`)).toBeTruthy();
			expect(screen.getByLabelText(`Push notifications for ${label}`)).toBeTruthy();
			expect(screen.getByLabelText(`Email notifications for ${label}`)).toBeTruthy();
		}
	});

	it("keeps push switch enabled when browser push is supported but not subscribed", () => {
		useMemberChatLinksMock.mockReturnValue({
			hasOrganizationContext: false,
			channels: [],
			isLoading: false,
			error: null,
			refetch: vi.fn(),
			isRetrying: false,
			generatedCodes: {},
			generatingCodeKey: null,
			generateLinkCodeAsync: vi.fn(),
			recheckingDiscordInstallationId: null,
			recheckDiscordDmAsync: vi.fn(),
			unlinkAccountAsync: vi.fn(),
			unlinkingProvider: null,
		});

		usePushNotificationsMock.mockReturnValue({
			isSupported: true,
			permission: "default",
			isSubscribed: false,
			subscribe: vi.fn(),
			unsubscribe: vi.fn(),
			requestPermission: vi.fn(),
			registration: null,
			isLoading: false,
		});

		render(<NotificationSettings />);

		expect(
			screen
				.getAllByLabelText("Push notifications for Request submitted")[0]
				.hasAttribute("disabled"),
		).toBe(false);
	});

	it("shows chat connections card alongside account-wide preferences when organization channels are available", () => {
		useMemberChatLinksMock.mockReturnValue({
			hasOrganizationContext: true,
			channels: [
				{
					provider: "telegram",
					available: true,
					status: "action_needed",
					installationId: "inst-tg",
					installationLabel: "@z8_acme_bot",
					botUsername: "z8_acme_bot",
					externalUsername: null,
					externalDisplayName: null,
					canGenerateLinkCode: true,
					canUnlink: false,
					recoveryHint: "link_required",
				},
			],
			isLoading: false,
			error: null,
			refetch: vi.fn(),
			isRetrying: false,
			generatedCodes: {},
			generatingCodeKey: null,
			generateLinkCodeAsync: vi.fn(),
			recheckingDiscordInstallationId: null,
			recheckDiscordDmAsync: vi.fn(),
			unlinkAccountAsync: vi.fn(),
			unlinkingProvider: null,
		});

		render(<NotificationSettings />);

		expect(screen.getByText("Chat connections")).toBeTruthy();
		expect(screen.getByText("Action needed")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Generate link code" })).toBeTruthy();
		expect(
			screen.getAllByLabelText("Email notifications for Request submitted").length,
		).toBeGreaterThan(0);
	});
});
