import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzleQueryFailure, serializedLog } from "@/test/log-redaction";

const mocks = vi.hoisted(() => ({ logError: vi.fn(), provider: vi.fn(), preferences: vi.fn() }));

vi.mock("@/db", () => ({
	db: { query: { notificationPreference: { findMany: mocks.preferences } } },
}));
vi.mock("@/lib/logger", () => ({
	createLogger: () => ({ debug: vi.fn(), error: mocks.logError, warn: vi.fn(), info: vi.fn() }),
}));
vi.mock("./kiosk-only-recipients", () => ({
	resolveNotificationRecipients: async () => ({ kind: "self" }),
}));
vi.mock("./notification-copy", async (importOriginal) => ({
	...(await importOriginal<typeof import("./notification-copy")>()),
	translatedContent: () => {
		throw new Error("copy unavailable");
	},
}));
vi.mock("@/lib/slack", () => ({
	getBotConfigByOrganization: mocks.provider,
	getChannelIdForUser: vi.fn(),
	postMessage: vi.fn(),
	sendApprovalMessageToManager: vi.fn(),
}));
vi.mock("@/lib/discord", () => ({
	getBotConfigByOrganization: mocks.provider,
	getChannelIdForUser: vi.fn(),
	sendMessage: vi.fn(),
	sendApprovalMessageToManager: vi.fn(),
}));
vi.mock("@/lib/telegram", () => ({
	getBotConfigByOrganization: mocks.provider,
	getChatIdForUser: vi.fn(),
	sendMessage: vi.fn(),
	sendApprovalMessageToManager: vi.fn(),
}));
vi.mock("@/lib/teams", () => ({
	getConversationReferenceForUser: mocks.provider,
	resolveTeamsOutboundTransportForOrganization: mocks.provider,
	sendProactiveMessage: vi.fn(),
	sendApprovalCardToManager: vi.fn(),
}));

const client = { ipAddress: "203.0.113.42", userAgent: "client-user-agent-canary" };
const user = { userId: "user-1", organizationId: "org-1" };
const alert = {
	...user,
	type: "password_changed" as const,
	title: "Password changed",
	message: "Your password was successfully changed.",
	metadata: { reason: "kept", ...client },
};

async function expectLoggedWithoutClient(message: string) {
	expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(expect.anything(), message);
	const logged = await serializedLog(mocks.logError.mock.calls[0][0]);
	expect(logged).toContain("user-1");
	expect(logged).not.toContain(client.ipAddress);
	expect(logged).not.toContain(client.userAgent);
	return logged;
}

// The first import of the channel module graph is slow when many suites run in parallel.
describe("a failed security alert in the log (#2353)", { timeout: 30_000 }, () => {
	beforeEach(() => vi.clearAllMocks());

	it("names a failed notification without the client, also when the query bound it", async () => {
		mocks.preferences.mockRejectedValue(
			drizzleQueryFailure("insert into notification", [JSON.stringify(alert.metadata)]),
		);
		const { createNotification } = await import("./notification-service");

		await createNotification(alert);

		const logged = await expectLoggedWithoutClient("Failed to create notification");
		expect(logged).toContain("22001");
		expect(logged).toContain("kept");
	});

	it.each([
		["Slack", async () => (await import("./slack-channel")).sendSlackNotification],
		["Teams", async () => (await import("./teams-channel")).sendTeamsNotification],
		["Telegram", async () => (await import("./telegram-channel")).sendTelegramNotification],
		["Discord", async () => (await import("./discord-channel")).sendDiscordNotification],
	])("names a failed %s message without the client", async (channel, load) => {
		mocks.provider.mockRejectedValue(new Error("provider unavailable"));
		const send = await load();

		await expect(send(alert)).rejects.toThrow("provider unavailable");

		const logged = await expectLoggedWithoutClient(`Failed to send ${channel} notification`);
		expect(logged).toContain("provider unavailable");
	});

	it.each([
		["onPasswordChanged", "Failed to trigger password changed notification"],
		["onTwoFactorEnabled", "Failed to trigger 2FA enabled notification"],
		["onTwoFactorDisabled", "Failed to trigger 2FA disabled notification"],
	] as const)("names a failed %s without the client", async (trigger, message) => {
		const triggers = await import("./triggers");

		await triggers[trigger]({ ...user, ...client });

		await expectLoggedWithoutClient(message);
	});
});
