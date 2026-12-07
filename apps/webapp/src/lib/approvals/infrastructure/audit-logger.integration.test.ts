/**
 * #2209: the approvals writer stores its rows through the audit write module, against a disposable
 * PostgreSQL database. A chain's entity type is plain text in the database, so a stored chain can
 * name one whose audit rows must not name the employee (#2122).
 */

import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingAuditSink, setExternalAuditSink } from "@/lib/audit/external-sink";
import { makeDatabaseService } from "@/lib/effect/services/database.service";
import { integrationAdminPool } from "@/test/integration-database";
import { statutoryFixture } from "@/test/statutory-fixtures";
import { progressApprovalChainIfLinked } from "../policies/chain-service";
import type { ApprovalDbService } from "../server/types";
import { createApprovalAuditLogger, logApprovalPolicyEvent } from "./audit-logger";

const { db } = await import("@/db");

describe("approval audit rows (#2209)", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	const admin = integrationAdminPool();
	const fx = statutoryFixture(admin, "t2209-approval");
	const sink = recordingAuditSink();
	let restoreSink: () => void;

	beforeEach(async () => {
		await fx.cleanup();
		sink.entries.length = 0;
		restoreSink = setExternalAuditSink(sink);
	});
	afterEach(() => restoreSink());
	afterAll(fx.cleanup);

	/** A pending one-stage chain stored with `entityType`, and how its approver rejects it. */
	async function storedChain(entityType: string) {
		const approver = await fx.employee(await fx.organization("a"), "approver");
		const { organizationId, employeeId, userId } = approver;
		const [policyId, chainId, requestId, entityId] = [1, 2, 3, 4].map(() => randomUUID());
		await admin.query(
			`insert into approval_policy (id, organization_id, name, priority, created_by, updated_at)
			 values ($1, $2, 'Policy', 1, $3, now())`,
			[policyId, organizationId, userId],
		);
		await admin.query(
			`insert into approval_chain_instance (id, organization_id, policy_id, policy_name_snapshot,
				entity_type, entity_id, requester_employee_id, current_stage_order, updated_at)
			 values ($1, $2, $3, 'Policy', $4, $5, $6, 1, now())`,
			[chainId, organizationId, policyId, entityType, entityId, employeeId],
		);
		await admin.query(
			`insert into approval_request (id, organization_id, entity_type, entity_id, requested_by, approver_id, updated_at)
			 values ($1, $2, $3, $4, $5, $5, now())`,
			[requestId, organizationId, entityType, entityId, employeeId],
		);
		await admin.query(
			`insert into approval_chain_stage_instance (organization_id, chain_instance_id, policy_stage_id, step_order,
				label_snapshot, approver_type_snapshot, resolved_approver_employee_id, approval_request_id, updated_at)
			 values ($1, $2, $3, 1, 'Stage', 'specific_employee', $4, $5, now())`,
			[organizationId, chainId, randomUUID(), employeeId, requestId],
		);
		const inTransaction = (
			run: (dbService: ApprovalDbService) => Effect.Effect<unknown, unknown>,
		) =>
			db.transaction((tx) =>
				Effect.runPromise(run(makeDatabaseService(tx as never) as unknown as ApprovalDbService)),
			);
		return {
			...approver,
			entityId: entityId as string,
			inTransaction,
			reject: () =>
				inTransaction((dbService) =>
					progressApprovalChainIfLinked(dbService, {
						approvalRequestId: requestId as string,
						actorEmployeeId: employeeId,
						actorUserId: userId,
						action: "reject",
					}),
				),
			stored: async () => ({
				status: (
					await admin.query("select status from approval_chain_instance where id = $1", [chainId])
				).rows[0].status,
				entries: (
					await admin.query(
						`select entity_type, entity_id, action, performed_by, employee_id, changes
						 from audit_log where organization_id = $1 order by action`,
						[organizationId],
					)
				).rows,
			}),
		};
	}

	it("rolls back a decision on a chain stored with a statutory context entity type", async () => {
		const chain = await storedChain("statutory_context");
		await expect(chain.reject()).rejects.toThrow();
		expect(await chain.stored()).toEqual({ status: "pending", entries: [] });
	});

	it("refuses a chain event on statutory context also without an acting employee", async () => {
		const chain = await storedChain("statutory_context");
		await expect(
			chain.inTransaction((dbService) =>
				logApprovalPolicyEvent(dbService, {
					organizationId: chain.organizationId,
					eventName: "approval_chain.created",
					entityType: "statutory_context" as never,
					entityId: chain.entityId,
					actorUserId: chain.userId,
					createdAt: new Date(),
				}),
			),
		).rejects.toThrow();
		expect((await chain.stored()).entries).toEqual([]);
	});

	it("stores chain events and decisions as before and forwards none", async () => {
		const chain = await storedChain("absence_entry");
		await chain.reject();
		const decision = {
			organizationId: chain.organizationId,
			approvalId: chain.entityId,
			approvalType: "absence_entry",
			entityId: chain.entityId,
			action: "bulk_reject",
			performedBy: chain.userId,
			previousStatus: "pending",
			newStatus: "rejected",
		} as const;
		await chain.inTransaction((dbService) =>
			createApprovalAuditLogger(dbService).logBatch([decision]),
		);

		const row = { entity_id: chain.entityId, performed_by: chain.userId };
		const event = {
			...row,
			entity_type: "absence_entry",
			employee_id: chain.employeeId,
			changes: JSON.stringify({ from: "pending", to: "rejected" }),
		};
		expect(await chain.stored()).toEqual({
			status: "rejected",
			entries: [
				{ ...event, action: "approval_chain.rejected" },
				{ ...event, action: "approval_chain.stage_rejected" },
				{
					...row,
					entity_type: "approval_request",
					action: "reject",
					employee_id: null,
					changes: JSON.stringify({
						from: "pending",
						to: "rejected",
						approvalType: "absence_entry",
						targetEntityId: chain.entityId,
					}),
				},
			],
		});
		expect(sink.entries).toEqual([]);
	});
});
