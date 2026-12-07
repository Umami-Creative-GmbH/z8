/**
 * #2211: a chat installation change and its audit entry commit together, while a failed
 * verification keeps its own error when its entry cannot be written.
 *
 * Runs against a disposable PostgreSQL database; the secret store and the chat providers are
 * replaced. A trigger on `audit_log` makes an audit insert fail, with the entry in its message.
 */

import { inspect } from "node:util";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingAuditSink, setExternalAuditSink } from "@/lib/audit/external-sink";
import { integrationAdminPool } from "@/test/integration-database";

const harness = vi.hoisted(() => ({ logged: [] as unknown[][] }));
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => null } } }));
vi.mock("@/lib/logger", async (original) => {
	const actual = await original<typeof import("@/lib/logger")>();
	const log = (...args: unknown[]) => void harness.logged.push(args);
	const recording = { error: log, warn: log, info: log, debug: log };
	return {
		...actual,
		logger: { ...actual.logger, ...recording },
		createLogger: () => ({ ...actual.logger, ...recording }),
	};
});

const { db } = await import("@/db");
const slack = await import("./slack-setup");
const telegram = await import("./telegram-setup");
const { handleTelegramInstallationWebhookRequest } = await import("./telegram-installation-routes");
const recovery = await import("./recovery-lifecycle");
const { retireSettledChatInstallations } = await import("./switch-lifecycle");

const ORG = "t2211-chat-org";
const USER = "t2211-chat-admin";
const APP = "A2211SECRETAPP";
const actor = { organizationId: ORG, actorUserId: USER };
const BOT_TOKEN = "222000222:AANewOrgOwnedTelegramBotToken1234";

const admin = integrationAdminPool();
const audit = recordingAuditSink();
setExternalAuditSink(audit);
const secrets = new Map<string, string>();
const stored = {
	secretStoreProvider: "vault" as const,
	storeSecret: async (_org: string, key: string, value: string) => void secrets.set(key, value),
	readSecret: async (_org: string, key: string) => secrets.get(key) ?? null,
	deleteSecret: async (_org: string, key: string) => void secrets.delete(key),
};
const identity = {
	appId: APP,
	teamId: "T2211",
	teamName: "Team",
	botId: "B2211",
	botUserId: "U2211",
	botUsername: "z8",
};
const slackDeps = {
	db,
	...stored,
	verifyBotMetadata: async () => ({ kind: "ok" as const, identity }),
	verifySlackBotMetadata: async () => ({ kind: "ok" as const, identity }),
};
const credentials = {
	botToken: "xoxb-2211-valid-token",
	signingSecret: "a1b2c3d4e5f60718293a4b5c",
};
const telegramDeps = {
	db,
	...stored,
	getMe: async () => ({
		kind: "ok" as const,
		result: { id: 222000222, username: "z8_bot", first_name: "Z8" },
	}),
	setWebhook: async () => ({ kind: "ok" as const, result: true as const }),
	setMyCommands: async () => ({ kind: "ok" as const, result: true as const }),
	answerCallbackQuery: async () => true,
	sendMessage: async () => {
		throw new Error("no message expected");
	},
};

async function cleanup() {
	await admin.query(
		"drop trigger if exists t2211_chat on audit_log; drop function if exists t2211_chat()",
	);
	await admin.query("delete from organization where id = $1", [ORG]);
	await admin.query('delete from "user" where id = $1', [USER]);
}

/** Every audit insert of the organization fails while `run` runs. */
async function withRefusedAudit<T>(run: () => Promise<T>): Promise<T> {
	await admin.query(`
		create function t2211_chat() returns trigger language plpgsql as $$
		begin raise exception 'refused %', new; end $$;
		create trigger t2211_chat before insert on audit_log for each row
		when (new.organization_id = '${ORG}') execute function t2211_chat();
	`);
	try {
		return await run();
	} finally {
		await admin.query("drop trigger t2211_chat on audit_log; drop function t2211_chat()");
	}
}

async function installations() {
	const { rows } = await admin.query<{ row: Record<string, unknown> }>(
		"select to_jsonb(i) as row from chat_installation i where organization_id = $1 order by id",
		[ORG],
	);
	return rows.map(({ row }) => row);
}

/** action, target and metadata of every entry; each names the admin and a chat installation. */
async function entries() {
	const { rows } = await admin.query<Record<string, string | null>>(
		`select action, entity_type, entity_id, performed_by, employee_id, changes, metadata
		 from audit_log where organization_id = $1 order by timestamp, id`,
		[ORG],
	);
	return rows.map((row) => {
		expect(row).toMatchObject({
			entity_type: "chat_installation",
			performed_by: USER,
			employee_id: null,
			changes: null,
		});
		return [
			row.action?.replace("chat_installation.", ""),
			row.entity_id,
			JSON.parse(row.metadata as string),
		];
	});
}

async function slackCandidate() {
	const { installationId } = await slack.prepareSlackCandidateInstallation(actor, slackDeps);
	const configured = await slack.configureSlackCandidateCredentials(
		{ ...actor, installationId, ...credentials },
		slackDeps,
	);
	expect(configured.kind).toBe("ok");
	return installationId;
}

const rotation = (installationId: string) => ({
	...actor,
	installationId,
	secrets: { bot_token: "xoxb-2211-rotated-token", signing_secret: "b1b2c3d4e5f60718293a4b5c" },
});

describe("chat installation audit entries (#2211)", () => {
	vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

	beforeEach(async () => {
		await cleanup();
		await admin.query(
			"insert into organization (id, name, slug, created_at) values ($1, 'Chat', $1, now())",
			[ORG],
		);
		await admin.query(
			`insert into "user" (id, name, email, created_at, updated_at)
			 values ($1, 'Admin', $1 || '@example.test', now(), now())`,
			[USER],
		);
		secrets.clear();
		audit.entries.length = 0;
		harness.logged.length = 0;
	});
	afterAll(cleanup);

	it("records each change of an installation with the facts it had before", async () => {
		const id = await slackCandidate();
		const rotated = await recovery.rotateChatInstallationCredentials(rotation(id), slackDeps);
		expect(rotated.kind).toBe("rotated");
		await recovery.revokeChatInstallation(
			{ ...actor, installationId: id, reason: "lost" },
			slackDeps,
		);
		// Already revoked: no second entry.
		await recovery.revokeChatInstallation({ ...actor, installationId: id }, slackDeps);
		await recovery.beginChatInstallationRestore({ ...actor, installationId: id }, slackDeps);

		const external = { externalAppId: APP, externalSpaceId: "T2211" };
		expect(await entries()).toEqual([
			["candidate_prepared", id, { provider: "slack", routeId: expect.any(String) }],
			[
				"credentials_stored",
				id,
				{
					provider: "slack",
					revisionId: expect.any(String),
					revisionNumber: 1,
					secretStoreProvider: "vault",
					...external,
				},
			],
			[
				"credentials_rotated",
				id,
				{
					provider: "slack",
					installationId: id,
					routeId: expect.any(String),
					previousRevisionId: expect.any(String),
					newRevisionId: expect.any(String),
					newRevisionNumber: 2,
					secretStoreProvider: "vault",
					queuedCleanupJobId: expect.any(String),
					...external,
				},
			],
			[
				"revoked",
				id,
				{
					provider: "slack",
					credentialSource: "organization_owned",
					endpointGeneration: expect.any(Number),
					queuedCredentialCleanupCount: 2,
					queuedEndpointCleanup: true,
					reason: "lost",
					z8InboxApprovalsPreserved: true,
				},
			],
			[
				"restore_started",
				id,
				{
					provider: "slack",
					previousStatus: "revoked",
					endpointGeneration: expect.any(Number),
					endpointState: "synced",
					requiresCredentials: true,
				},
			],
		]);
		expect(audit.entries).toHaveLength(5);
	});

	it("changes nothing when the entry of a change cannot be written", async () => {
		const id = await slackCandidate();
		const before = await installations();
		const keys = [...secrets.keys()];
		audit.entries.length = 0;

		await withRefusedAudit(async () => {
			const refused = "Could not store an audit entry";
			await expect(telegram.prepareTelegramCandidateInstallation(actor, { db })).rejects.toThrow(
				refused,
			);
			const revoke = recovery.revokeChatInstallation({ ...actor, installationId: id }, slackDeps);
			await expect(revoke).rejects.toThrow(refused);
			// A rotation compensates the secret it already stored, and keeps its refusal.
			expect(
				await recovery.rotateChatInstallationCredentials(rotation(id), slackDeps),
			).toMatchObject({ kind: "refused", code: "credential_write_failed" });
		});

		expect(await installations()).toEqual(before);
		expect([...secrets.keys()]).toEqual(keys);
		expect(audit.entries).toEqual([]);
		expect(inspect(harness.logged, { depth: null })).not.toContain(APP);
	});

	it("keeps the verification's own error when its entry cannot be written", async () => {
		const { installationId } = await slack.prepareSlackCandidateInstallation(actor, slackDeps);
		harness.logged.length = 0;
		const configure = () =>
			slack.configureSlackCandidateCredentials(
				{ ...actor, installationId, ...credentials },
				{
					...slackDeps,
					verifyBotMetadata: async () => ({
						kind: "invalid_token" as const,
						slackError: "invalid_auth",
					}),
				},
			);

		expect(await withRefusedAudit(configure)).toMatchObject({
			kind: "error",
			code: "invalid_bot_token",
		});
		expect(harness.logged).toEqual([
			[
				{ action: "chat_installation.verification_failed", organizationId: ORG },
				"Could not store an audit entry",
			],
		]);
		expect(await installations()).toMatchObject([{ verification_state: "failed" }]);

		await configure();
		expect((await entries()).slice(1)).toEqual([
			[
				"verification_failed",
				installationId,
				{ provider: "slack", step: "identity", failureCode: "invalid_bot_token" },
			],
		]);
	});

	it("logs instead of naming a user nobody is, once the bot's creator is deleted", async () => {
		const { installationId, routeId } = await telegram.prepareTelegramCandidateInstallation(
			actor,
			telegramDeps,
		);
		const configured = await telegram.configureTelegramCandidateCredentials(
			{ ...actor, installationId, botToken: BOT_TOKEN },
			telegramDeps,
		);
		expect(configured.kind).toBe("ok");
		const webhookSecret = [...secrets].find(([key]) => key.endsWith("/webhook_secret"))?.[1];
		const receive = () =>
			handleTelegramInstallationWebhookRequest(
				{
					routeId,
					secretTokenHeader: webhookSecret ?? null,
					rawBody: JSON.stringify({ update_id: 1 }),
				},
				telegramDeps,
			);

		expect((await receive()).body).toMatchObject({ verificationRecorded: true });
		const inbound = {
			provider: "telegram",
			revisionId: expect.any(String),
			eventType: "update",
			readyForSwitch: false,
		};
		expect((await entries()).at(-1)).toEqual(["inbound_verified", installationId, inbound]);

		const count = (await entries()).length;
		await admin.query("update chat_installation set created_by_user_id = null where id = $1", [
			installationId,
		]);
		harness.logged.length = 0;
		expect((await receive()).body).toMatchObject({ verificationRecorded: true });
		expect(await entries()).toHaveLength(count);
		expect(harness.logged).toEqual([
			[
				{ organizationId: ORG, installationId, ...inbound },
				"Telegram webhook verified without an audit entry",
			],
		]);
	});

	it("retires an installation together with its entry", async () => {
		const id = await slackCandidate();
		await admin.query("update chat_installation set status = 'retiring' where id = $1", [id]);
		const sweep = () => retireSettledChatInstallations(new Date(), { db, organizationId: ORG });

		await expect(withRefusedAudit(sweep)).rejects.toThrow("Could not store an audit entry");
		expect(await installations()).toMatchObject([{ status: "retiring" }]);

		expect(await sweep()).toMatchObject({ retiredInstallationIds: [id] });
		expect((await entries()).at(-1)).toEqual([
			"retired",
			id,
			expect.objectContaining({ provider: "slack", reason: "work_settled" }),
		]);
	});
});
