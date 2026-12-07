import { db as defaultDb } from "@/db";
import type { AuditAction } from "@/lib/audit-logger";
import {
	type AuditInsertClient,
	type AuditRecord,
	type AuditTrail,
	recordStandalone,
	withAuditTrail,
} from "@/lib/audit-trail";
import type { ChatInstallationsDb } from "./types";

/** A redacted audit event of a chat installation: never a secret. */
export interface ChatInstallationAuditEvent {
	action: AuditAction;
	/** A user; an event without one is logged instead. */
	actorId: string;
	organizationId: string;
	targetId: string;
	metadata: Record<string, unknown>;
}

export type RecordChatAudit = (event: ChatInstallationAuditEvent) => Promise<void>;

export interface ChatAuditDeps<Db extends ChatInstallationsDb = ChatInstallationsDb> {
	db?: Db;
	/** Replaces the audit log, for tests. */
	recordAudit?: RecordChatAudit;
}

function auditRecordOf({ actorId, ...event }: ChatInstallationAuditEvent): AuditRecord {
	return { ...event, actorUserId: actorId, targetType: "chat_installation" };
}

/** Records the event in the transaction that makes the change. */
export async function recordChatAudit(
	tx: AuditInsertClient,
	audit: AuditTrail,
	event: ChatInstallationAuditEvent,
): Promise<void> {
	await audit.record(tx, auditRecordOf(event));
}

/**
 * A change of an installation and its audit event, in one transaction (#2211). Calls to the secret
 * store and the chat provider belong before or after it.
 */
export function auditedChatTransaction<Db extends ChatInstallationsDb, T>(
	deps: ChatAuditDeps<Db> | undefined,
	change: (tx: Db, record: RecordChatAudit) => Promise<T>,
): Promise<T> {
	const database: Pick<ChatInstallationsDb, "transaction"> = deps?.db ?? defaultDb;
	return withAuditTrail((audit) =>
		database.transaction((rawTx) =>
			change(
				rawTx as unknown as Db,
				deps?.recordAudit ?? ((event) => recordChatAudit(rawTx, audit, event)),
			),
		),
	);
}

/** `auditedChatTransaction` on a setup repository; a test's own repository has no transaction. */
export function auditedChatChange<Db extends ChatInstallationsDb, Repository, T>(
	deps: (ChatAuditDeps<Db> & { repository?: Repository }) | undefined,
	repositoryOn: (tx: Db) => Repository,
	change: (repository: Repository, record: RecordChatAudit) => Promise<T>,
): Promise<T> {
	if (deps?.repository) {
		return change(deps.repository, (event) => reportChatEvent(deps, event));
	}
	return auditedChatTransaction(deps, (tx, record) => change(repositoryOn(tx), record));
}

/**
 * Records an event that is no change, such as a failed verification. A failed insert is only
 * logged, so the caller's own result reaches the user.
 */
export async function reportChatEvent(
	deps: ChatAuditDeps | undefined,
	event: ChatInstallationAuditEvent,
): Promise<void> {
	if (deps?.recordAudit) return deps.recordAudit(event);
	await recordStandalone(deps?.db ?? defaultDb, auditRecordOf(event), { onFailure: "report" });
}
