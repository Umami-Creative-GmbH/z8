import * as filesystem from "node:fs";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as nativeSourceAnalysis from "@/lib/typescript/native-source-analysis";
import * as approvalWriteBoundary from "./approval-write-boundary";
import {
	CANONICAL_SOURCE_WRITE_OWNERS,
	CANONICAL_WRITE_OWNERS,
	SOURCE_WRITE_EXCEPTIONS,
	scanApprovalWriteBoundary,
	scanApprovalWriteInventory,
	TEMPORARY_LEGACY_WRITE_EXCEPTIONS,
	workRecordsSeamViolation,
} from "./approval-write-boundary";
import {
	ApprovalWriteBoundaryAnalysisLimitError,
	findProtectedApprovalSqlMutations,
	PROTECTED_APPROVAL_TABLES,
} from "./approval-write-boundary-sql";
import {
	analyzeApprovalWriteMutationSources,
	analyzeApprovalWriteMutations,
	type ApprovalWriteAnalysisWork,
} from "./approval-write-boundary-typescript";

// Give Vitest a replaceable builtin namespace; all functions forward to real fs
// except the exact targets controlled by the two restored spies below.
vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
}));

const FILE_NAME = "/repo/apps/webapp/src/lib/approvals/fixture.ts";
const CHAIN_SERVICE_FILE_NAME =
	"/repo/apps/webapp/src/lib/approvals/policies/chain-service.ts";

describe("approval write boundary raw SQL analyzer", () => {
	it("exports exactly the approved protected approval tables", () => {
		expect(PROTECTED_APPROVAL_TABLES).toEqual([
			"approval_request",
			"approval_chain_instance",
			"approval_chain_stage_instance",
			"approval_workflow",
			"approval_workflow_stage",
			"approval_stage_assignment",
			"approval_workflow_event",
			"approval_workflow_command",
			"approval_requester_projection",
			"approval_inbox_projection",
			"approval_outbox",
			"approval_outbox_delivery",
			"approval_workflow_rollout",
			"approval_workflow_migration_issue",
			"approval_evidence_control",
			"approval_submitted_revision",
			"approval_review_binding",
			"approval_decision_evidence",
			"approval_presentation_control",
			"approval_invocation",
			"approval_delivery_control",
			"approval_delivery_message",
			"approval_delivery_work",
			"approval_delivery_intent",
		]);
	});
	it.each([
		[
			"insert",
			"insert into approval_workflow_event (id) values ('event-1')",
			[{ operation: "insert", table: "approval_workflow_event" }],
		],
		[
			"upsert",
			"insert into approval_outbox (id) values ('outbox-1') on conflict (id) do update set payload = excluded.payload",
			[
				{ operation: "insert", table: "approval_outbox" },
				{ operation: "update", table: "approval_outbox" },
			],
		],
		[
			"writable CTE",
			"with removed as (delete from approval_request where id = 'request-1') select * from removed",
			[{ operation: "delete", table: "approval_request" }],
		],
		[
			"update",
			"update public.approval_workflow set version = version + 1",
			[{ operation: "update", table: "approval_workflow" }],
		],
		[
			"delete",
			"delete from approval_chain_stage_instance where id = 'stage-1'",
			[{ operation: "delete", table: "approval_chain_stage_instance" }],
		],
	] as const)("extracts a raw SQL %s mutation", (_name, sqlText, expected) => {
		expect(findProtectedApprovalSqlMutations(sqlText)).toEqual(expected);
	});

	it("detects every protected ordinary work-period source column", async () => {
		const source = `import { db, workPeriod } from "@/db";
const table = workPeriod;
const values = {
  approvalStatus: "approved", pendingChanges: null,
  approvalWorkflowId: workflowId, canonicalRecordId: recordId,
  clockInId, clockOutId, startTime, endTime, durationMinutes,
  updatedAt: new Date(),
};
db.update(table).set(values);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				columns: [
					"approval_status",
					"approval_workflow_id",
					"canonical_record_id",
					"clock_in_id",
					"clock_out_id",
					"duration_minutes",
					"end_time",
					"pending_changes",
					"start_time",
				],
				fileName: FILE_NAME,
				line: 9,
				operation: "update",
				table: "work_period",
			},
		]);
	});

	it("detects a binding write through a nested typed database service", async () => {
		const source = `import { workPeriod } from "@/db/schema";
import type { ApprovalDbService } from "@/lib/approvals/server/types";
interface Input { dbService: ApprovalDbService; workflowId: string }
export async function bindSource(input: Input) {
  await input.dbService.db.update(workPeriod).set({ approvalWorkflowId: input.workflowId });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 9,
				columns: ["approval_workflow_id"],
				fileName: FILE_NAME,
				functionName: "bindSource",
				line: 5,
				operation: "update",
				table: "work_period",
			},
		]);
	});

	it("protects direct work-period status writes", async () => {
		const source = `import { db, workPeriod } from "@/db";
db.update(workPeriod).set({ pendingChanges: null, updatedAt: new Date() });`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				columns: ["pending_changes"],
				operation: "update",
				table: "work_period",
			}),
		]);
	});

	it("detects canonical Drizzle base, work, and allocation writes", async () => {
		const source = `import { db, timeRecord, timeRecordWork, timeRecordAllocation } from "@/db";
export function directCanonicalWrites() {
  db.update(timeRecord).set({
    approvalState: "approved", startAt, endAt, durationMinutes,
    organizationId, employeeId, updatedAt,
  });
  db.insert(timeRecordWork).values({
    recordId, organizationId, recordKind: "work", workCategoryId,
    workLocationType, computationMetadata,
  });
  db.insert(timeRecordAllocation).values({
    id, organizationId, recordId, allocationKind, projectId,
    costCenterId, weightPercent, createdAt,
  });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				columns: [
					"approval_state",
					"duration_minutes",
					"employee_id",
					"end_at",
					"organization_id",
					"start_at",
				],
				functionName: "directCanonicalWrites",
				operation: "update",
				semantic: "ordinary_finalization",
				table: "time_record",
			}),
			expect.objectContaining({
				columns: [
					"computation_metadata",
					"organization_id",
					"record_id",
					"record_kind",
					"work_category_id",
					"work_location_type",
				],
				operation: "insert",
				semantic: "policy_clock_out_terminal_break",
				table: "time_record_work",
			}),
			expect.objectContaining({
				columns: [
					"allocation_kind",
					"cost_center_id",
					"created_at",
					"id",
					"organization_id",
					"project_id",
					"record_id",
					"weight_percent",
				],
				operation: "insert",
				semantic: "policy_clock_out_terminal_break",
				table: "time_record_allocation",
			}),
		]);
	});

	it("tracks protected writes through Pick clients, transaction aliases, and injected database services", async () => {
		const source = `import type { db } from "@/db";
import { timeRecord, timeRecordWork, workPeriod } from "@/db/schema";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { Effect } from "effect";
type InsertClient = Pick<typeof db, "insert">;
type TransactionClient = Parameters<Parameters<typeof db.transaction>[0]>[0];
export function createForCompletedPeriod(client: InsertClient) {
  return client.insert(timeRecordWork).values({ recordId, organizationId, recordKind: "work", workCategoryId, workLocationType, computationMetadata });
}
export function applyCorrectionWritesInTransaction(tx: TransactionClient) {
  tx.update(workPeriod).set({ clockInId, startTime, durationMinutes });
}
export function createTimeRecord() {
  return Effect.gen(function* () {
    const dbService = yield* DatabaseService;
    return dbService.db.insert(timeRecord).values({ organizationId, employeeId, startAt, endAt, durationMinutes, approvalState: "approved" });
  });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				functionName: "createForCompletedPeriod",
				operation: "insert",
				table: "time_record_work",
			}),
			expect.objectContaining({
				functionName: "applyCorrectionWritesInTransaction",
				operation: "update",
				table: "work_period",
			}),
			expect.objectContaining({
				functionName: "createTimeRecord",
				operation: "insert",
				table: "time_record",
			}),
		]);
	});

	it("does not trust arbitrary insert and update receiver lookalikes", async () => {
		const source = `import { timeRecord, workPeriod } from "@/db/schema";
function lookalike(formatter: { insert(value: unknown): any; update(value: unknown): any }) {
  formatter.insert(timeRecord).values({ approvalState: "approved" });
  formatter.update(workPeriod).set({ approvalStatus: "approved" });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
	});

	it("tracks trusted database receivers through const object properties and aliases", async () => {
		const source = `import { db, timeRecord, workPeriod } from "@/db";
const holder = { nested: { database: db } };
const alias = holder;
export function ownedObjectWrite() {
  alias.nested.database.update(workPeriod).set({ approvalStatus: "approved" });
}
const lookalike = { nested: { database: formatter } };
lookalike.nested.database.insert(timeRecord).values({ approvalState: "approved" });
const replaced = { database: db };
replaced.database = formatter;
replaced.database.update(workPeriod).set({ approvalStatus: "approved" });`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				functionName: "ownedObjectWrite",
				operation: "update",
				table: "work_period",
			}),
		]);
	});

	it("invalidates object receiver provenance only along the accessed path", async () => {
		const source = `import { db, workPeriod } from "@/db";
const direct = { db, note: "before" };
direct.note = "after";
direct.db.update(workPeriod).set({ approvalStatus: "approved" });
const nested = { branch: { db, note: "before" } };
nested.branch.note = "after";
nested.branch.db.update(workPeriod).set({ approvalStatus: "approved" });
const replacedReceiver = { db };
replacedReceiver.db = formatter;
replacedReceiver.db.update(workPeriod).set({ approvalStatus: "approved" });
const replacedAncestor = { branch: { db } };
Object.assign(replacedAncestor.branch, input);
replacedAncestor.branch.db.update(workPeriod).set({ approvalStatus: "approved" });
let replacedRoot = { branch: { db } };
replacedRoot = input;
replacedRoot.branch.db.update(workPeriod).set({ approvalStatus: "approved" });`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({ line: 4, table: "work_period" }),
			expect.objectContaining({ line: 7, table: "work_period" }),
		]);
	});

	it("preserves reachable receiver provenance across scoped and conditional mutations", async () => {
		const source = `import { db, workPeriod } from "@/db";
export function thenBranch(condition: boolean) {
  const holder = { db };
  if (condition) holder.db = formatter;
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function elseBranch(condition: boolean) {
  const holder = { db };
  if (condition) holder.note = input;
  else holder.db = formatter;
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function bothBranches(condition: boolean) {
  const holder = { db };
  if (condition) holder.db = formatter;
  else holder.db = otherFormatter;
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function loopMutation(items: unknown[]) {
  const holder = { db };
  for (const item of items) holder.db = item;
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function tryMutation() {
  const holder = { db };
  try { holder.db = formatter; } catch {}
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function nestedFunctionMutation() {
  const holder = { db };
  function mutateLater() { holder.db = formatter; }
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function conditionalRestore(condition: boolean) {
  const holder = { db };
  holder.db = formatter;
  if (condition) holder.db = db;
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function unconditionalTrustedReplacement() {
  const holder = { db: formatter };
  holder.db = db;
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function unconditionalReceiver() {
  const holder = { db };
  holder.db = formatter;
  holder.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function unconditionalAncestor() {
  const holder = { nested: { db } };
  holder.nested = input;
  holder.nested.db.update(workPeriod).set({ approvalStatus: "approved" });
}`;

		expect(
			(await analyzeApprovalWriteMutations(source, FILE_NAME)).map(
				(mutation) => mutation.functionName,
			),
		).toEqual([
			"thenBranch",
			"elseBranch",
			"bothBranches",
			"loopMutation",
			"tryMutation",
			"nestedFunctionMutation",
			"conditionalRestore",
			"unconditionalTrustedReplacement",
		]);
	});

	it("allows an exact owner through an object-held receiver but rejects a wrong function", async () => {
		const path = "src/lib/approvals/server/work-period-approvals.ts";
		await withApprovalWriteTree(
			{
				[path]: `import { db, workPeriod } from "@/db";
const holder = { db };
export function bindPreCanonicalOrdinaryWorkflow() {
  return holder.db.update(workPeriod).set({ approvalWorkflowId: "workflow" });
}
export function wrongObjectOwner() {
  return holder.db.update(workPeriod).set({ approvalWorkflowId: "workflow" });
}`,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({ functionName: "wrongObjectOwner", path }),
				]);
			},
		);
	});

	it("tracks direct Effect DatabaseService extraction, aliases, and destructuring", async () => {
		const source = `import { timeRecord, workPeriod } from "@/db/schema";
import { DatabaseService } from "@/lib/effect/services/database.service";
export function* directYield() {
  const service = yield* DatabaseService;
  const alias = service;
  alias.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export function* destructuredYield() {
  const { db: client } = yield* DatabaseService;
  client.insert(timeRecord).values({ organizationId, employeeId, startAt, endAt, durationMinutes, approvalState: "approved" });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				functionName: "directYield",
				table: "work_period",
			}),
			expect.objectContaining({
				functionName: "destructuredYield",
				table: "time_record",
			}),
		]);
	});

	it("does not trust a local DatabaseService lookalike", async () => {
		const source = `import { workPeriod } from "@/db/schema";
const DatabaseService = formatter;
function* lookalike() {
  const service = yield* DatabaseService;
  service.db.update(workPeriod).set({ approvalStatus: "approved" });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
	});

	it("tracks a DatabaseService yielded in Effect.gen through aliases, destructuring, and helpers", async () => {
		const source = `import { timeRecord, workPeriod } from "@/db/schema";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { Effect } from "effect";
function approveWith(service) {
  service.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export const aliased = Effect.gen(function* () {
  const service = yield* DatabaseService;
  const alias = service;
  alias.db.update(workPeriod).set({ approvalStatus: "approved" });
});
export const destructured = Effect.gen(function* () {
  const { db: client } = yield* DatabaseService;
  client.insert(timeRecord).values({ organizationId, employeeId, startAt, endAt, durationMinutes, approvalState: "approved" });
});
export const viaHelper = Effect.gen(function* () {
  approveWith(yield* DatabaseService);
});`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({ line: 5, table: "work_period" }),
			expect.objectContaining({ line: 10, table: "work_period" }),
			expect.objectContaining({ line: 14, table: "time_record" }),
		]);
	});

	it("does not trust DatabaseService passed through an arbitrary wrapper call", async () => {
		const source = `import { workPeriod } from "@/db/schema";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { Effect } from "effect";
function* arbitraryWrapper() {
  const service = yield* wrap(DatabaseService);
  service.db.update(workPeriod).set({ approvalStatus: "approved" });
}
export const wrapped = Effect.gen(function* () {
  const service = yield* wrap(DatabaseService);
  service.db.update(workPeriod).set({ approvalStatus: "approved" });
});`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
	});

	it.each([
		`import { sql } from "drizzle-orm";
const table = input;
sql.raw("update " + table + " set approval_status = 'approved'");`,
		`import { db } from "@/db";
const table = input;
db.execute("delete from " + table);`,
		`import { sql } from "drizzle-orm";
const schema = input;
sql\`update \${schema}.work_period set approval_status = 'approved'\`;`,
		`import { sql } from "drizzle-orm";
const table = input;
sql\`insert into public.\${table} (approval_status) values ('approved')\`;`,
	] as const)("fails closed for a dynamic SQL mutation target", async (source) => {
		await expect(analyzeApprovalWriteMutations(source, FILE_NAME)).rejects.toThrow(
			/dynamic SQL mutation target/i,
		);
	});

	it("keeps a static SQL target with parameterized values precise", async () => {
		const source = `import { sql } from "drizzle-orm";
sql\`update work_period set approval_status = \${status} where id = \${id}\`;`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				columns: ["approval_status"],
				operation: "update",
				table: "work_period",
			}),
		]);
	});

	it("fails closed when a protected payload identifier is reassigned or mutated", async () => {
		const source = `import { db, workPeriod } from "@/db";
export function reassigned(input: object) {
  let values = { approvalWorkflowId: "workflow-1" };
  values = input;
  db.update(workPeriod).set(values);
}
export function mutated(input: object) {
  const values = { approvalWorkflowId: "workflow-1" };
  Object.assign(values, input);
  db.update(workPeriod).set(values);
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				functionName: "reassigned",
				uncertainty: "dynamic_payload",
			}),
			expect.objectContaining({
				functionName: "mutated",
				uncertainty: "dynamic_payload",
			}),
		]);
	});

	it("rejects allowed-then-input reassignment inside an exact owner capability", async () => {
		const path = "src/lib/approvals/server/work-period-submission.ts";
		await withApprovalWriteTree(
			{
				[path]: `import { db, workPeriod } from "@/db";
export function bindSourceWorkflow(input: object) {
  let values = { approvalWorkflowId: "workflow-1" };
  values = input;
  return db.update(workPeriod).set(values);
}`,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						functionName: "bindSourceWorkflow",
						path,
						uncertainty: "dynamic_payload",
					}),
				]);
			},
		);
	});

	it("keeps a const payload identifier precise", async () => {
		const source = `import { db, workPeriod } from "@/db";
const values = { approvalWorkflowId: "workflow-1" };
db.update(workPeriod).set(values);`;

		const mutations = await analyzeApprovalWriteMutations(source, FILE_NAME);
		expect(mutations).toEqual([
			expect.objectContaining({
				columns: ["approval_workflow_id"],
			}),
		]);
		expect(mutations[0]).not.toHaveProperty("uncertainty");
	});

	it("does not carry an old object mutation across a payload reassignment", async () => {
		const source = `import { db, workPeriod } from "@/db";
let values = {};
Object.assign(values, input);
values = { approvalWorkflowId: "workflow-1" };
db.update(workPeriod).set(values);`;

		const mutations = await analyzeApprovalWriteMutations(source, FILE_NAME);
		expect(mutations).toEqual([
			expect.objectContaining({ columns: ["approval_workflow_id"] }),
		]);
		expect(mutations[0]).not.toHaveProperty("uncertainty");
	});

	it("tracks static payload property writes without widening unrelated keys", async () => {
		const source = `import { db, workPeriod } from "@/db";
export function unprotected() {
  const values = { approvalWorkflowId: "workflow-1" };
  values.updatedAt = input;
  db.update(workPeriod).set(values);
}
export function protectedWrite() {
  const values = { updatedAt: "initial" };
  values.approvalStatus = "approved";
  db.update(workPeriod).set(values);
}`;

		const mutations = await analyzeApprovalWriteMutations(source, FILE_NAME);
		expect(mutations).toEqual([
			expect.objectContaining({
				columns: ["approval_workflow_id"],
				functionName: "unprotected",
			}),
			expect.objectContaining({
				columns: ["approval_status"],
				functionName: "protectedWrite",
			}),
		]);
		expect(mutations).toEqual(
			expect.not.arrayContaining([
				expect.objectContaining({ uncertainty: "dynamic_payload" }),
			]),
		);
	});

	it("keeps conditional static payload keys exact across branches, loops, and try blocks", async () => {
		const source = `import { db, workPeriod } from "@/db";
export function unprotectedIf(condition: boolean) {
  const values = { approvalWorkflowId: "workflow-1" };
  if (condition) values.updatedAt = input;
  db.update(workPeriod).set(values);
}
export function unprotectedLoop(items: unknown[]) {
  const values = { approvalWorkflowId: "workflow-1" };
  for (const item of items) values.updatedAt = item;
  db.update(workPeriod).set(values);
}
export function unprotectedTry() {
  const values = { approvalWorkflowId: "workflow-1" };
  try { values.updatedAt = input; } catch {}
  db.update(workPeriod).set(values);
}
export function protectedIf(condition: boolean) {
  const values = { updatedAt: "initial" };
  if (condition) values.approvalStatus = "approved";
  db.update(workPeriod).set(values);
}
export function protectedLoop(items: unknown[]) {
  const values = { updatedAt: "initial" };
  for (const item of items) values.approvalStatus = item;
  db.update(workPeriod).set(values);
}
export function protectedTry() {
  const values = { updatedAt: "initial" };
  try { values.approvalStatus = "approved"; } catch {}
  db.update(workPeriod).set(values);
}
export function computedIf(condition: boolean, key: string) {
  const values = { approvalWorkflowId: "workflow-1" };
  if (condition) values[key] = input;
  db.update(workPeriod).set(values);
}
export function computedLoop(items: string[]) {
  const values = { approvalWorkflowId: "workflow-1" };
  for (const key of items) values[key] = input;
  db.update(workPeriod).set(values);
}
export function computedTry(key: string) {
  const values = { approvalWorkflowId: "workflow-1" };
  try { values[key] = input; } catch {}
  db.update(workPeriod).set(values);
}`;

		const mutations = await analyzeApprovalWriteMutations(source, FILE_NAME);
		expect(
			mutations.map(({ columns, functionName, uncertainty }) => ({
				columns,
				functionName,
				uncertainty,
			})),
		).toEqual([
			{
				columns: ["approval_workflow_id"],
				functionName: "unprotectedIf",
				uncertainty: undefined,
			},
			{
				columns: ["approval_workflow_id"],
				functionName: "unprotectedLoop",
				uncertainty: undefined,
			},
			{
				columns: ["approval_workflow_id"],
				functionName: "unprotectedTry",
				uncertainty: undefined,
			},
			{
				columns: ["approval_status"],
				functionName: "protectedIf",
				uncertainty: undefined,
			},
			{
				columns: ["approval_status"],
				functionName: "protectedLoop",
				uncertainty: undefined,
			},
			{
				columns: ["approval_status"],
				functionName: "protectedTry",
				uncertainty: undefined,
			},
			{
				columns: ["approval_workflow_id"],
				functionName: "computedIf",
				uncertainty: "dynamic_payload",
			},
			{
				columns: ["approval_workflow_id"],
				functionName: "computedLoop",
				uncertainty: "dynamic_payload",
			},
			{
				columns: ["approval_workflow_id"],
				functionName: "computedTry",
				uncertainty: "dynamic_payload",
			},
		]);
	});

	it("fails closed for unknown payload writes, replacements, and helper calls", async () => {
		const source = `import { db, workPeriod } from "@/db";
export function computed(key: string) {
  const values = { approvalWorkflowId: "workflow-1" };
  values[key] = input;
  db.update(workPeriod).set(values);
}
export function replaced(input: object) {
  let values = { approvalWorkflowId: "workflow-1" };
  values = input;
  db.update(workPeriod).set(values);
}
export function helperCall() {
  const values = { approvalWorkflowId: "workflow-1" };
  mutate(values);
  db.update(workPeriod).set(values);
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				functionName: "computed",
				uncertainty: "dynamic_payload",
			}),
			expect.objectContaining({
				functionName: "replaced",
				uncertainty: "dynamic_payload",
			}),
			expect.objectContaining({
				functionName: "helperCall",
				uncertainty: "dynamic_payload",
			}),
		]);
	});

	it("distinguishes global Object.assign from shadowed and lookalike calls", async () => {
		const source = `import { db, workPeriod } from "@/db";
export function globalReadOnly() {
  const values = { approvalWorkflowId: "workflow-1" };
  Object.assign({}, values);
  db.update(workPeriod).set(values);
}
export function shadowed(Object: { assign(target: object, input: object): void }) {
  const values = { approvalWorkflowId: "workflow-1" };
  Object.assign(values, input);
  db.update(workPeriod).set(values);
}
export function lookalike() {
  const values = { approvalWorkflowId: "workflow-1" };
  helper.assign(values, input);
  db.update(workPeriod).set(values);
}`;

		const mutations = await analyzeApprovalWriteMutations(source, FILE_NAME);
		expect(mutations).toEqual([
			expect.objectContaining({ functionName: "globalReadOnly" }),
			expect.objectContaining({
				functionName: "shadowed",
				uncertainty: "dynamic_payload",
			}),
			expect.objectContaining({
				functionName: "lookalike",
				uncertainty: "dynamic_payload",
			}),
		]);
		expect(mutations[0]).not.toHaveProperty("uncertainty");
	});

	it("extracts the complete ordinary and terminal-split raw SQL graph", () => {
		expect(
			findProtectedApprovalSqlMutations(`
update work_period set approval_status = 'approved', pending_changes = null,
  approval_workflow_id = $1, canonical_record_id = $2, clock_in_id = $3,
  clock_out_id = $4, start_time = $5, end_time = $6, duration_minutes = $7;
update time_record set approval_state = 'approved', end_at = $1, duration_minutes = $2;
insert into time_record (id, organization_id, employee_id, record_kind, start_at,
  end_at, duration_minutes, approval_state, origin) values ($1, $2, $3, 'work', $4, $5, $6, 'approved', 'clock');
insert into time_record_work (record_id, organization_id, record_kind, work_category_id,
  work_location_type, computation_metadata) values ($1, $2, 'work', $3, $4, $5);
insert into time_record_allocation (id, organization_id, record_id, allocation_kind,
  project_id, cost_center_id, weight_percent) values ($1, $2, $3, $4, $5, $6, $7);
`),
		).toEqual([
			{
				columns: [
					"approval_status",
					"approval_workflow_id",
					"canonical_record_id",
					"clock_in_id",
					"clock_out_id",
					"duration_minutes",
					"end_time",
					"pending_changes",
					"start_time",
				],
				operation: "update",
				table: "work_period",
			},
			{
				columns: ["approval_state", "duration_minutes", "end_at"],
				operation: "update",
				semantic: "ordinary_finalization",
				table: "time_record",
			},
			{
				columns: [
					"approval_state",
					"duration_minutes",
					"employee_id",
					"end_at",
					"id",
					"organization_id",
					"origin",
					"record_kind",
					"start_at",
				],
				operation: "insert",
				semantic: "policy_clock_out_terminal_break",
				table: "time_record",
			},
			{
				columns: [
					"computation_metadata",
					"organization_id",
					"record_id",
					"record_kind",
					"work_category_id",
					"work_location_type",
				],
				operation: "insert",
				semantic: "policy_clock_out_terminal_break",
				table: "time_record_work",
			},
			{
				columns: [
					"allocation_kind",
					"cost_center_id",
					"id",
					"organization_id",
					"project_id",
					"record_id",
					"weight_percent",
				],
				operation: "insert",
				semantic: "policy_clock_out_terminal_break",
				table: "time_record_allocation",
			},
		]);
	});

	it("detects hidden correction inserts through database and payload aliases", async () => {
		const source = `import { db as database, timeEntry as entries } from "@/db";
const transaction = database;
const row = { type: "correction", replacesEntryId: originalId, isSuperseded: true };
transaction.insert(entries).values(row);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				columns: ["is_superseded", "replaces_entry_id", "type"],
				fileName: FILE_NAME,
				line: 4,
				operation: "insert",
				semantic: "correction",
				table: "time_entry",
			},
		]);
	});

	it("retains targeted insert keys when an additional spread is dynamic", async () => {
		const source = `import { db, timeEntry } from "@/db";
function insertCorrection(extra: Record<string, unknown>) {
  return db.insert(timeEntry).values({ type: "correction", replacesEntryId: originalId, ...extra });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 10,
				columns: ["replaces_entry_id", "type"],
				fileName: FILE_NAME,
				functionName: "insertCorrection",
				line: 3,
				operation: "insert",
				semantic: "correction",
				table: "time_entry",
				uncertainty: "dynamic_payload",
			},
		]);
	});

	it.each([
		[
			"parameter",
			`import { db, workPeriod } from "@/db";
function mutate(patch: object) {
  return db.update(workPeriod).set(patch);
}`,
			"work_period",
			"update",
		],
		[
			"alias",
			`import { db, timeEntry } from "@/db";
function mutate(patch: object) {
  const values = patch;
  return db.update(timeEntry).set(values);
}`,
			"time_entry",
			"update",
		],
		[
			"helper return",
			`import { db, timeEntry } from "@/db";
declare function correctionValues(): object;
function mutate() {
  return db.insert(timeEntry).values(correctionValues());
}`,
			"time_entry",
			"insert",
		],
		[
			"object spread",
			`import { db, workPeriod } from "@/db";
function mutate(patch: object) {
  return db.update(workPeriod).set({ updatedAt: now, ...patch });
}`,
			"work_period",
			"update",
		],
	] as const)(
		"fails closed for an unresolved targeted Drizzle %s payload",
		async (_name, source, table, operation) => {
			expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
				expect.objectContaining({
					functionName: "mutate",
					operation,
					table,
					uncertainty: "dynamic_payload",
				}),
			]);
		},
	);

	it("ignores row bookkeeping and a time entry's note, which no work rule reads", async () => {
		const source = `import { db, timeEntry, timeRecord, workPeriod } from "@/db";
db.update(workPeriod).set({ updatedAt: now });
db.update(timeRecord).set({ updatedAt: now, updatedBy: actor });
db.update(timeEntry).set({ notes });`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
	});

	it("keeps a payload uncertain when explicit keys follow an earlier dynamic spread", async () => {
		const source = `import { db, timeEntry } from "@/db";
function insertCorrection(extra: object) {
  return db.insert(timeEntry).values({
    ...extra,
    type: "correction",
    replacesEntryId: originalId,
    isSuperseded: true,
    supersededById: null,
  });
}`;

		const findings = await analyzeApprovalWriteMutations(source, FILE_NAME);
		expect(findings).toEqual([
			expect.objectContaining({
				columns: [
					"is_superseded",
					"replaces_entry_id",
					"superseded_by_id",
					"type",
				],
				semantic: "correction",
				table: "time_entry",
				// The spread may write any other column of the entry (Time Tracking ADR 0010).
				uncertainty: "dynamic_payload",
			}),
		]);
	});

	it("attributes anonymous callback writes to the nearest named enclosing function", async () => {
		const source = `import { db, timeEntry, workPeriod } from "@/db";
export async function importClockodoData(entry: object, period: object) {
  return db.transaction(async (tx) => {
    await tx.insert(timeEntry).values(entry);
    await tx.insert(workPeriod).values(period);
  });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				functionName: "importClockodoData",
				operation: "insert",
				table: "time_entry",
				uncertainty: "dynamic_payload",
			}),
			expect.objectContaining({
				functionName: "importClockodoData",
				operation: "insert",
				table: "work_period",
				uncertainty: "dynamic_payload",
			}),
		]);
	});

	it("detects correction lifecycle updates without banning other time-entry writes", async () => {
		const source = `import { db, timeEntry } from "@/db";
db.update(timeEntry).set({ isSuperseded: false, supersededById: null });
db.update(timeEntry).set({ notes: "ordinary edit" });`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				columns: ["is_superseded", "superseded_by_id"],
				fileName: FILE_NAME,
				line: 2,
				operation: "update",
				semantic: "correction_lifecycle",
				table: "time_entry",
			},
		]);
	});

	it("detects an inactive correction delete with exact lineage constraints", async () => {
		const source = `import { db, timeEntry } from "@/db";
import { and, eq, isNull } from "drizzle-orm";
export function hiddenDelete(id: string, originalId: string) {
  return db.delete(timeEntry).where(and(
    eq(timeEntry.id, id),
    eq(timeEntry.type, "correction"),
    eq(timeEntry.replacesEntryId, originalId),
    eq(timeEntry.isSuperseded, true),
    isNull(timeEntry.supersededById),
  ));
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 10,
				columns: [
					"is_superseded",
					"replaces_entry_id",
					"superseded_by_id",
					"type",
				],
				fileName: FILE_NAME,
				functionName: "hiddenDelete",
				line: 4,
				operation: "delete",
				semantic: "inactive_correction",
				table: "time_entry",
			},
		]);
	});

	it("reports a time-entry bulk delete without the inactive-correction meaning", async () => {
		const source = `import { db, timeEntry } from "@/db";
db.delete(timeEntry).where(inArray(timeEntry.employeeId, employeeIds));`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 2,
				operation: "delete",
				table: "time_entry",
			},
		]);
	});

	it.each([
		[
			"workflow binding update",
			"update work_period set pending_changes = null, approval_workflow_id = $1 where id = $2",
			[
				{
					columns: ["approval_workflow_id", "pending_changes"],
					operation: "update",
					table: "work_period",
				},
			],
		],
		[
			"correction insert",
			"insert into time_entry (id, type, replaces_entry_id, is_superseded) values ($1, 'correction', $2, true)",
			[
				{
					columns: ["id", "is_superseded", "replaces_entry_id", "type"],
					operation: "insert",
					semantic: "correction",
					table: "time_entry",
				},
			],
		],
		[
			"correction lifecycle update",
			"update time_entry set is_superseded = false, superseded_by_id = null where id = $1",
			[
				{
					columns: ["is_superseded", "superseded_by_id"],
					operation: "update",
					semantic: "correction_lifecycle",
					table: "time_entry",
				},
			],
		],
		[
			"inactive correction delete",
			"delete from time_entry where type = 'correction' and replaces_entry_id = $1 and is_superseded = true and superseded_by_id is null",
			[
				{
					columns: [
						"is_superseded",
						"replaces_entry_id",
						"superseded_by_id",
						"type",
					],
					operation: "delete",
					semantic: "inactive_correction",
					table: "time_entry",
				},
			],
		],
	] as const)("extracts targeted raw SQL %s", (_name, sqlText, expected) => {
		expect(findProtectedApprovalSqlMutations(sqlText)).toEqual(expected);
	});

	it("rejects a hidden direct source write outside its owner", async () => {
		await withApprovalWriteTree(
			{
				"src/app/api/time-entries/corrections/hidden.ts":
					'import { db, workPeriod } from "@/db";\nexport function writeHiddenBinding() {\nconst target = workPeriod;\nreturn db.update(target).set({ approvalWorkflowId: "workflow-1" });\n}',
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						columns: ["approval_workflow_id"],
						functionName: "writeHiddenBinding",
						kind: "mutation",
						operation: "update",
						path: "src/app/api/time-entries/corrections/hidden.ts",
						table: "work_period",
					}),
				]);
			},
		);
	});

	it("rejects hidden correction deletes in action, REST, and demo paths", async () => {
		const hiddenDelete = `import { db, timeEntry } from "@/db";
import { and, eq, isNull } from "drizzle-orm";
export function hiddenDelete(id: string, originalId: string) {
  return db.delete(timeEntry).where(and(eq(timeEntry.id, id), eq(timeEntry.type, "correction"), eq(timeEntry.replacesEntryId, originalId), eq(timeEntry.isSuperseded, true), isNull(timeEntry.supersededById)));
}`;
		await withApprovalWriteTree(
			{
				"src/app/actions.ts": hiddenDelete,
				"src/app/api/time-entries/corrections/route.ts": hiddenDelete,
				"src/lib/demo/hidden-correction.ts": hiddenDelete,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual(
					[
						"src/app/actions.ts",
						"src/app/api/time-entries/corrections/route.ts",
						"src/lib/demo/hidden-correction.ts",
					].map((path) =>
						expect.objectContaining({
							functionName: "hiddenDelete",
							kind: "mutation",
							operation: "delete",
							path,
							semantic: "inactive_correction",
							table: "time_entry",
						}),
					),
				);
			},
		);
	});

	it("conservatively resolves a protected branch of a ternary table expression", async () => {
		const source = `import { approvalRequest, db } from "@/db";
db.delete(condition ? approvalRequest : unrelatedTable);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 2,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it.each(["||=", "&&=", "??="] as const)(
		"conservatively tracks a protected logical assignment through %s",
		async (operator) => {
			const source = `import { approvalRequest, db } from "@/db";
let table = unrelatedTable;
table ${operator} approvalRequest;
db.delete(table);`;

			expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toHaveLength(1);
			expect((await analyzeApprovalWriteMutations(source, FILE_NAME))[0]).toMatchObject(
				{
					operation: "delete",
					table: "approval_request",
				},
			);
		},
	);

	it.each([
		[
			"comments between an ESM import clause, from, and module",
			`import { db as client } /* clause */ from /* module */ "@/db";
const operation = "del" + "ete";
const table = "approval_" + "request";
client.execute(operation + " from " + table);`,
		],
		[
			"a comment between from and its module literal",
			`import { db as client } from /* module */ "@/db";
const operation = "del" + "ete";
const table = "approval_" + "request";
client.execute(operation + " from " + table);`,
		],
		[
			"an escaped imported database identifier",
			`import { d\\u0062 as client } from "@/db";
const operation = "del" + "ete";
const table = "approval_" + "request";
client.execute(operation + " from " + table);`,
		],
		[
			"a commented require call",
			`const { db: client } = require /* call */ ("@/db");
const operation = "del" + "ete";
const table = "approval_" + "request";
client.execute(operation + " from " + table);`,
		],
		[
			"an ESM namespace with trivia and a bracket call",
			`import /* import */ * as database from /* module */ "@/db";
const operation = "del" + "ete";
const table = "approval_" + "request";
database.db["execute"](operation + " from " + table);`,
		],
		[
			"a dynamic import with call trivia",
			`const database = await import /* call */ ("@/db");
const operation = "del" + "ete";
const table = "approval_" + "request";
database.db.execute(operation + " from " + table);`,
		],
		[
			"an import type with from trivia",
			`import type { ApprovalDatabase as Db } from /* module */ "@/lib/approvals/server/types";
declare const client: Db;
const operation = "del" + "ete";
const table = "approval_" + "request";
client["execute"](operation + " from " + table);`,
		],
		[
			"an escaped Drizzle SQL identifier",
			`import { s\\u0071l as query } /* clause */ from /* module */ "drizzle-orm";
const operation = "del" + "ete";
const table = "approval_" + "request";
query\`\${operation} from \${table}\`;`,
		],
	] as const)(
		"keeps trusted-module trivia scanner-equivalent for %s",
		async (_name, source) => {
			await withApprovalWriteTree(
				{ "scripts/module-trivia.ts": source },
				async (workspaceRoot) => {
					const path = "scripts/module-trivia.ts";
					const expected = (await analyzeApprovalWriteMutations(
						source,
						join(workspaceRoot, path),
					)).map(({ fileName: _fileName, ...mutation }) => ({
						...mutation,
						kind: "mutation" as const,
						path,
					}));
					expect(expected).toHaveLength(1);
					expect(
						await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
					).toEqual(expected);
				},
			);
		},
	);

	it.each([
		[
			"ambiguous slash syntax",
			`import { db } from "@/db";
const pattern = /approval/i;
db.execute(dynamicStatement);`,
		],
		[
			"an unsupported alphanumeric escape",
			`import { db } from "@/db";
const label = "\\q";
db.execute(dynamicStatement);`,
		],
	] as const)("fails the literal screen open for %s", async (_name, source) => {
		await withApprovalWriteTree(
			{ "scripts/unknown-literal-syntax.ts": source },
			async (workspaceRoot) => {
				const withNativeProgram = vi.spyOn(
					nativeSourceAnalysis,
					"withNativeProgram",
				);
				try {
					expect(
						await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
					).toEqual([]);
					expect(withNativeProgram).toHaveBeenCalledTimes(1);
				} finally {
					withNativeProgram.mockRestore();
				}
			},
		);
	});

	it.each([
		[
			"parameter default",
			`function mutate(table = approvalRequest) {
	db.delete(table);
}`,
		],
		[
			"parameter destructuring default",
			`function mutate({ table = approvalRequest } = {}) {
	db.delete(table);
}`,
		],
		[
			"assignment destructuring default",
			`let table;
({ table = approvalRequest } = unrelatedSource);
db.delete(table);`,
		],
	] as const)("tracks a protected %s initializer", async (_name, body) => {
		const source = `import { approvalRequest, db } from "@/db";
${body}`;
		const result = await analyzeApprovalWriteMutations(source, FILE_NAME);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({
			operation: "delete",
			table: "approval_request",
		});
	});

	it("tracks loop assignment targets conservatively", async () => {
		const source = `import { approvalRequest, db } from "@/db";
let table = unrelatedTable;
for (table of [approvalRequest]) {}
db.delete(table);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toHaveLength(1);
		expect((await analyzeApprovalWriteMutations(source, FILE_NAME))[0]).toMatchObject({
			operation: "delete",
			table: "approval_request",
		});
	});

	it("does not let an uncalled nested-function write erase outer provenance", async () => {
		const source = `import { approvalRequest, db } from "@/db";
let table = approvalRequest;
function notCalled() {
	table = unrelatedTable;
}
db.delete(table);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 6,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("makes outer writes before invocation visible inside a nested closure", async () => {
		const source = `import { approvalRequest, db } from "@/db";
let table = unrelatedTable;
let database = unrelatedDatabase;
function mutate() {
	database.delete(table);
}
table = approvalRequest;
database = db;
mutate();`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				line: 5,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it.each([
		[
			"before the call",
			`table = approvalRequest;
database = db;
table = unrelatedTable;
database = unrelatedDatabase;
mutate();`,
		],
		[
			"after the call",
			`table = approvalRequest;
database = db;
mutate();
table = unrelatedTable;
database = unrelatedDatabase;`,
		],
	] as const)(
		"unions possible ancestor table and receiver writes %s",
		async (_name, writesAndCall) => {
			const source = `import { approvalRequest, db } from "@/db";
let table = unrelatedTable;
let database = unrelatedDatabase;
function mutate() {
	database.delete(table);
}
${writesAndCall}`;

			expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
				{
					column: 2,
					fileName: FILE_NAME,
					line: 5,
					operation: "delete",
					table: "approval_request",
				},
			]);
		},
	);

	it("handles quoted, schema-qualified, ONLY, commented, and multiple statements", () => {
		expect(
			findProtectedApprovalSqlMutations(`
				INSERT INTO "audit"."approval_requester_projection" (id) VALUES ('projection-1');
				UPDATE /* target */ ONLY public.approval_workflow_stage SET position = 2;
				DELETE-- target follows
				FROM ONLY "public"."approval_inbox_projection";
			`),
		).toEqual([
			{ operation: "insert", table: "approval_requester_projection" },
			{ operation: "update", table: "approval_workflow_stage" },
			{ operation: "delete", table: "approval_inbox_projection" },
		]);
	});

	it("decodes a PostgreSQL Unicode-escaped protected identifier", () => {
		expect(
			findProtectedApprovalSqlMutations(
				`UPDATE U&"approval_workflow_!0065vent" UESCAPE '!' SET version = 2`,
			),
		).toEqual([{ operation: "update", table: "approval_workflow_event" }]);
	});

	it("decodes a Unicode surrogate-pair schema before a protected identifier", () => {
		expect(
			findProtectedApprovalSqlMutations(
				String.raw`UPDATE U&"\D83D\DE00".approval_request SET status = 'approved'`,
			),
		).toEqual([{ operation: "update", table: "approval_request" }]);
	});

	it("parses SEARCH and CYCLE suffixes before a final protected mutation", () => {
		expect(
			findProtectedApprovalSqlMutations(`
WITH RECURSIVE walk(id) AS (SELECT id FROM walk)
SEARCH DEPTH FIRST BY id SET order_path
CYCLE id SET is_cycle USING cycle_path
UPDATE approval_workflow SET version = version + 1;
`),
		).toEqual([{ operation: "update", table: "approval_workflow" }]);
	});

	it("extracts every possible protected MERGE operation", () => {
		expect(
			findProtectedApprovalSqlMutations(`
MERGE INTO "public"."approval_request" AS target
USING source_requests AS source ON target.id = source.id
WHEN MATCHED THEN UPDATE SET status = source.status
WHEN MATCHED AND source.deleted THEN DELETE
WHEN NOT MATCHED THEN INSERT (id, status) VALUES (source.id, source.status);
`),
		).toEqual([
			{ operation: "update", table: "approval_request" },
			{ operation: "delete", table: "approval_request" },
			{ operation: "insert", table: "approval_request" },
		]);
	});

	it("continues parsing MERGE operations after DO NOTHING", () => {
		expect(
			findProtectedApprovalSqlMutations(`
MERGE INTO approval_request AS target
USING source_requests AS source ON target.id = source.id
WHEN MATCHED AND source.ignored THEN DO NOTHING
WHEN MATCHED THEN UPDATE SET status = source.status
WHEN MATCHED AND source.deleted THEN DELETE
WHEN NOT MATCHED THEN INSERT (id, status) VALUES (source.id, source.status);
`),
		).toEqual([
			{ operation: "update", table: "approval_request" },
			{ operation: "delete", table: "approval_request" },
			{ operation: "insert", table: "approval_request" },
		]);
	});

	it("preserves preceding MERGE operations before DO NOTHING", () => {
		expect(
			findProtectedApprovalSqlMutations(`
MERGE INTO approval_request AS target
USING source_requests AS source ON target.id = source.id
WHEN MATCHED THEN UPDATE SET status = source.status
WHEN MATCHED AND source.deleted THEN DELETE
WHEN NOT MATCHED THEN INSERT (id, status) VALUES (source.id, source.status)
WHEN NOT MATCHED AND source.ignored THEN DO NOTHING;
`),
		).toEqual([
			{ operation: "update", table: "approval_request" },
			{ operation: "delete", table: "approval_request" },
			{ operation: "insert", table: "approval_request" },
		]);
	});

	it("extracts every protected TRUNCATE target and COPY FROM target", () => {
		expect(
			findProtectedApprovalSqlMutations(`
TRUNCATE TABLE approval_request, public.approval_outbox CASCADE;
COPY "public"."approval_outbox_delivery" (id, outbox_id) FROM STDIN;
`),
		).toEqual([
			{ operation: "delete", table: "approval_request" },
			{ operation: "delete", table: "approval_outbox" },
			{ operation: "insert", table: "approval_outbox_delivery" },
		]);
	});

	it.each([
		"MERGE INTO approval_request",
		"MERGE INTO approval_request USING source_rows ON true WHEN MATCHED THEN UPDATE",
		"MERGE INTO approval_request USING source_rows ON true WHEN MATCHED THEN DO",
		"MERGE INTO approval_request USING source_rows ON true WHEN MATCHED THEN DO NOTHING DELETE",
		"TRUNCATE TABLE approval_request,",
		"COPY approval_outbox (id) FROM",
		"COPY approval_outbox (id) TO STDOUT",
	] as const)(
		"ignores malformed or non-writing extended SQL: %s",
		(sqlText) => {
			expect(findProtectedApprovalSqlMutations(sqlText)).toEqual([]);
		},
	);

	it("integrates MERGE, TRUNCATE, and COPY through TypeScript SQL forms", async () => {
		const source = `import { db } from "@/db";
import { sql } from "drizzle-orm";
sql\`MERGE INTO approval_request AS target USING source_rows AS source ON target.id = source.id WHEN MATCHED THEN DELETE\`;
sql.raw("TRUNCATE TABLE approval_outbox");
db.execute("COPY approval_outbox_delivery (id) FROM STDIN");`;

		expect(
			(await analyzeApprovalWriteMutations(source, FILE_NAME)).map(
				({ operation, table }) => ({ operation, table }),
			),
		).toEqual([
			{ operation: "delete", table: "approval_request" },
			{ operation: "delete", table: "approval_outbox" },
			{ operation: "insert", table: "approval_outbox_delivery" },
		]);
	});

	it("ignores operation-looking text in comments and PostgreSQL strings", () => {
		expect(
			findProtectedApprovalSqlMutations(`
				SELECT 'delete from approval_request';
				SELECT E'update approval_workflow set version = 2';
				SELECT $$ insert into approval_outbox values ('fake') $$;
				SELECT $body$ delete from approval_chain $body$;
				-- update approval_workflow_rollout set mode = 'complete'
				SELECT 1 /* insert into approval_chain values ('fake') */;
			`),
		).toEqual([]);
	});

	it("unwraps executable EXPLAIN ANALYZE without treating plain EXPLAIN as a write", () => {
		expect(
			findProtectedApprovalSqlMutations(
				"EXPLAIN ANALYZE DELETE FROM approval_request",
			),
		).toEqual([{ operation: "delete", table: "approval_request" }]);
		expect(
			findProtectedApprovalSqlMutations("EXPLAIN DELETE FROM approval_request"),
		).toEqual([]);
	});

	it("preserves repeated raw SQL mutations in deterministic source order", () => {
		expect(
			findProtectedApprovalSqlMutations(`
				delete from approval_outbox_delivery;
				update approval_workflow_command set status = 'claimed';
				delete from approval_outbox_delivery;
			`),
		).toEqual([
			{ operation: "delete", table: "approval_outbox_delivery" },
			{ operation: "update", table: "approval_workflow_command" },
			{ operation: "delete", table: "approval_outbox_delivery" },
		]);
	});

	it.each([
		"UPDATE approval_request",
		"UPDATE approval_request WHERE id = 'request-1'",
		"UPDATE approval_request SET",
		"UPDATE approval_request SET status = $1 WHERE",
		"INSERT INTO approval_outbox",
		"INSERT INTO approval_outbox (id)",
		"INSERT INTO approval_outbox nonsense",
		"INSERT INTO approval_outbox (id) VALUES",
		"INSERT INTO approval_outbox (id) VALUES ($1) ON CONFLICT (id) DO UPDATE",
		"DELETE FROM approval_request WHERE",
	] as const)("ignores malformed protected mutation SQL: %s", (sqlText) => {
		expect(findProtectedApprovalSqlMutations(sqlText)).toEqual([]);
	});

	it.each([
		[
			"aliased update",
			"UPDATE approval_request AS request SET status = 'approved'",
			[{ operation: "update", table: "approval_request" }],
		],
		[
			"default-values insert",
			"INSERT INTO approval_outbox DEFAULT VALUES",
			[{ operation: "insert", table: "approval_outbox" }],
		],
		[
			"select insert",
			"INSERT INTO approval_outbox (id) SELECT id FROM source_rows",
			[{ operation: "insert", table: "approval_outbox" }],
		],
		[
			"table insert",
			"INSERT INTO approval_outbox TABLE source_outbox_rows",
			[{ operation: "insert", table: "approval_outbox" }],
		],
		[
			"overriding-values insert",
			"INSERT INTO approval_outbox (id) OVERRIDING SYSTEM VALUE VALUES ('outbox-1')",
			[{ operation: "insert", table: "approval_outbox" }],
		],
		[
			"placeholder update",
			"UPDATE approval_request SET status = $1 WHERE id = $2",
			[{ operation: "update", table: "approval_request" }],
		],
		[
			"placeholder values insert",
			"INSERT INTO approval_outbox (id) VALUES ($1)",
			[{ operation: "insert", table: "approval_outbox" }],
		],
		[
			"placeholder delete predicate",
			"DELETE FROM approval_request WHERE id = $1",
			[{ operation: "delete", table: "approval_request" }],
		],
	] as const)("accepts a valid %s", (_name, sqlText, expected) => {
		expect(findProtectedApprovalSqlMutations(sqlText)).toEqual(expected);
	});

	it("fails closed when raw SQL command nesting exceeds its limit", () => {
		let sql = "delete from approval_request";
		for (let level = 0; level < 66; level += 1) {
			sql = `with cte_${level} as (${sql}) select 1`;
		}

		expect(() => findProtectedApprovalSqlMutations(sql)).toThrowError(
			ApprovalWriteBoundaryAnalysisLimitError,
		);
		try {
			findProtectedApprovalSqlMutations(sql);
		} catch (error) {
			expect(error).toMatchObject({
				code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
				limit: "sql_command_depth",
			});
		}
	});

	it("fails closed before lexing an oversized raw SQL string", () => {
		expect(() =>
			findProtectedApprovalSqlMutations(`select '${"x".repeat(1_000_001)}'`),
		).toThrowError(
			expect.objectContaining({
				code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
				limit: "sql_text_length",
			}),
		);
	});

	it.each([
		["statement count", "select 1;".repeat(1_025), "sql_statement_count"],
		["token count", "x ".repeat(100_001), "sql_token_count"],
	] as const)(
		"fails closed at the raw SQL %s limit",
		(_name, sqlText, limit) => {
			let error: unknown;
			try {
				findProtectedApprovalSqlMutations(sqlText);
			} catch (caught) {
				error = caught;
			}

			expect(error).toBeInstanceOf(ApprovalWriteBoundaryAnalysisLimitError);
			expect(error).toMatchObject({
				code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
				limit,
			});
		},
	);
});

describe("approval write boundary TypeScript analyzer", () => {
	it("matches independent analysis and preserves deterministic source order in a batch", async () => {
		const sources = [
			{
				fileName: "/repo/apps/webapp/src/lib/approvals/z-last.ts",
				source:
					'import { approvalOutbox, db } from "@/db";\ndb.insert(approvalOutbox);',
			},
			{
				fileName: "/repo/apps/webapp/src/lib/approvals/a-first.ts",
				source:
					'import { approvalRequest, db } from "@/db";\ndb.delete(approvalRequest);',
			},
		] as const;

		expect(await analyzeApprovalWriteMutationSources(sources)).toEqual(
			(await Promise.all(sources.map(async ({ fileName, source }) => ({
				fileName,
				mutations: await analyzeApprovalWriteMutations(source, fileName),
				ok: true,
			})))),
		);
	});

	it.each(["ts", "js", "cjs", "tsx"] as const)(
		"isolates duplicate script globals in batched .%s analysis",
		async (extension) => {
			const safe = {
				fileName: `/repo/scripts/a-safe.${extension}`,
				source: 'const statement = "select 1";',
			};
			const dangerous = {
				fileName: `/repo/scripts/z-dangerous.${extension}`,
				source: `const { sql } = require("drizzle-orm");
const statement = "delete from approval_request";
sql.raw(statement);`,
			};
			const independent = await analyzeApprovalWriteMutations(
				dangerous.source,
				dangerous.fileName,
			);

			expect(independent).toHaveLength(1);
			expect(await analyzeApprovalWriteMutationSources([safe, dangerous])).toEqual([
				{ fileName: safe.fileName, mutations: [], ok: true },
				{ fileName: dangerous.fileName, mutations: independent, ok: true },
			]);
		},
	);

	it("isolates malformed source errors within a batch", async () => {
		const sources = [
			{
				fileName: "/repo/apps/webapp/src/lib/approvals/good.ts",
				source:
					'import { approvalRequest, db } from "@/db";\ndb.delete(approvalRequest);',
			},
			{
				fileName: "/repo/apps/webapp/src/lib/approvals/broken.ts",
				source: 'import { approvalRequest, db } from "@/db";\ndb.delete(',
			},
			{
				fileName: "/repo/apps/webapp/src/lib/approvals/harmless.ts",
				source: "formatter.delete(localTable);",
			},
		] as const;

		const results = await analyzeApprovalWriteMutationSources(sources);

		expect(results[0]).toMatchObject({
			fileName: sources[0].fileName,
			mutations: [expect.objectContaining({ table: "approval_request" })],
			ok: true,
		});
		expect(results[1]).toMatchObject({
			error: expect.stringContaining("analysis parse error"),
			fileName: sources[1].fileName,
			ok: false,
		});
		expect(results[2]).toEqual({
			fileName: sources[2].fileName,
			mutations: [],
			ok: true,
		});
	});

	it("returns deterministic per-file errors for a normalized batch path collision", async () => {
		const sources = [
			{
				fileName: "/repo/nested/../same.ts",
				source: 'const statement = "select 1";',
			},
			{
				fileName: "/repo/same.ts",
				source: 'const statement = "delete from approval_request";',
			},
		] as const;
		const error =
			"Native source path collision at /repo/same.ts: /repo/nested/../same.ts, /repo/same.ts";

		expect(await analyzeApprovalWriteMutationSources(sources)).toEqual(
			sources.map(({ fileName }) => ({ error, fileName, ok: false })),
		);
	});

	it("does not retain source or provenance when analyzing the same file again", async () => {
		const protectedSource = `import { approvalRequest, db } from "@/db";
db.delete(approvalRequest);`;
		const harmlessSource = `const approvalRequest = localTable;
const db = formatter;
db.delete(approvalRequest);`;

		expect(
			await analyzeApprovalWriteMutations(protectedSource, FILE_NAME),
		).toHaveLength(1);
		expect(await analyzeApprovalWriteMutations(harmlessSource, FILE_NAME)).toEqual(
			[],
		);
	});

	it("canonicalizes Windows dot segments before resolving relative DB imports", async () => {
		const source = `import { approvalRequest } from "../../db/schema/approval";
import { db } from "../../db";
db.delete(approvalRequest);`;
		const fileName =
			"C:\\repo\\apps\\webapp\\src\\junk\\..\\lib\\approvals\\fixture.ts";

		expect(await analyzeApprovalWriteMutations(source, fileName)).toEqual([
			{
				column: 1,
				fileName,
				line: 3,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("trusts transaction callback parameters and their aliases from a trusted database", async () => {
		const source = `import { approvalRequest, db } from "@/db";
db.transaction(async (transaction) => {
	const tx = transaction;
	await tx.update(approvalRequest).set({ status: "approved" });
});`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 8,
				fileName: FILE_NAME,
				line: 4,
				operation: "update",
				table: "approval_request",
			},
		]);
	});

	it("trusts a transaction type derived from a trusted database transaction API", async () => {
		const source = `import type { db } from "@/db";
import { approvalRequest } from "@/db/schema";
type Transaction = Pick<Parameters<Parameters<typeof db.transaction>[0]>[0], "update">;
function mutate(input: { tx: Transaction }) {
	input.tx.update(approvalRequest).set({ status: "approved" });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				line: 5,
				operation: "update",
				table: "approval_request",
			},
		]);
	});

	it("does not trust callback parameters from an unrelated transaction method", async () => {
		const source = `import { approvalRequest } from "@/db";
runner.transaction(async (tx) => {
	tx.delete(approvalRequest);
});`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
	});

	it("finds the audited production transaction writes", async () => {
		const fixtures = [
			"src/lib/absences/sick-vacation-override.ts",
			"src/lib/time-record/migration/backfill.ts",
			"src/lib/jobs/organization-cleanup.ts",
		] as const;
		const results = (await Promise.all(fixtures.map(async (relativePath) => {
			const fileName = join(process.cwd(), relativePath);
			return {
				relativePath,
				writes: (await analyzeApprovalWriteMutations(
					readFileSync(fileName, "utf8"),
					fileName,
				)).filter(({ table }) => table === "approval_request"),
			};
		})));

		expect(results).toEqual([
			{
				relativePath: fixtures[0],
				writes: [
					expect.objectContaining({
						operation: "update",
						table: "approval_request",
					}),
					expect.objectContaining({
						operation: "insert",
						table: "approval_request",
					}),
				],
			},
			// Absences' approval links; work periods' link where work records attaches (#1224).
			{
				relativePath: fixtures[1],
				writes: [
					expect.objectContaining({
						operation: "update",
						table: "approval_request",
					}),
				],
			},
			// Tenant deletion removes approval rows through the organization
			// cascade only (#306); it writes no approval table directly.
			{ relativePath: fixtures[2], writes: [] },
		]);
	});

	it("analyzes executable JavaScript modules by filename", async () => {
		const source = `import { sql } from "drizzle-orm";
import { approvalRequest, db } from "@/db";
db.delete(approvalRequest);
sql\`update approval_workflow set version = 2\`;`;
		const fileName = "/repo/apps/webapp/scripts/approval-writes.mjs";

		expect(await analyzeApprovalWriteMutations(source, fileName)).toEqual([
			{
				column: 1,
				fileName,
				line: 3,
				operation: "delete",
				table: "approval_request",
			},
			{
				column: 5,
				fileName,
				line: 4,
				operation: "update",
				table: "approval_workflow",
			},
		]);
	});

	it("tracks trusted CommonJS require destructuring and namespaces", async () => {
		const source = `const database = require("@/db");
const schema = require("@/db/schema");
const { sql: query } = require("drizzle-orm");
const { approvalRequest } = schema;
database.db.delete(approvalRequest);
query\`update approval_workflow set version = 2\`;`;
		const fileName = "/repo/apps/webapp/scripts/approval-writes.cjs";

		expect(
			(await analyzeApprovalWriteMutations(source, fileName)).map(
				({ operation, table }) => ({ operation, table }),
			),
		).toEqual([
			{ operation: "delete", table: "approval_request" },
			{ operation: "update", table: "approval_workflow" },
		]);
	});

	it("tracks trusted dynamic import destructuring and namespaces", async () => {
		const source = `const database = await import("@/db");
const { approvalRequest } = await import("@/db/schema");
const { sql } = await import("drizzle-orm");
database.db.delete(approvalRequest);
sql\`insert into approval_outbox default values\`;`;
		const fileName = "/repo/apps/webapp/scripts/approval-writes.mjs";

		expect(
			(await analyzeApprovalWriteMutations(source, fileName)).map(
				({ operation, table }) => ({ operation, table }),
			),
		).toEqual([
			{ operation: "delete", table: "approval_request" },
			{ operation: "insert", table: "approval_outbox" },
		]);
	});

	it("does not trust CommonJS or dynamic imports from unrelated modules", async () => {
		const commonJs = `const { db, approvalRequest } = require("unrelated-db");
db.delete(approvalRequest);`;
		const moduleSource = `const database = await import("unrelated-db");
const schema = await import("unrelated-schema");
database.db.delete(schema.approvalRequest);`;

		expect(
			await analyzeApprovalWriteMutations(commonJs, "/repo/scripts/unrelated.cjs"),
		).toEqual([]);
		expect(
			await analyzeApprovalWriteMutations(
				moduleSource,
				"/repo/scripts/unrelated.mjs",
			),
		).toEqual([]);
	});
	it("reports named, renamed, namespace, alias, wrapped, and bracket-call mutations", async () => {
		const source = `import {
	approvalRequest,
	approvalOutbox as outbox,
	db,
} from "@/db";
import * as schema from "@/db/schema";
const target = outbox;
db.insert(approvalRequest).values(value);
db["update"]((schema.approvalWorkflowStage as unknown)).set(value);
db.delete(target);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 8,
				operation: "insert",
				table: "approval_request",
			},
			{
				column: 1,
				fileName: FILE_NAME,
				line: 9,
				operation: "update",
				table: "approval_workflow_stage",
			},
			{
				column: 1,
				fileName: FILE_NAME,
				line: 10,
				operation: "delete",
				table: "approval_outbox",
			},
		]);
	});

	it("does not treat a schema namespace as a database namespace receiver", async () => {
		const source = `import * as schema from "@/db/schema";
import * as database from "@/db";
schema.db.execute("delete from approval_request");
database.db.execute("delete from approval_request");`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 4,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("recognizes every real protected schema symbol from its defining module", async () => {
		const source = `import { approvalRequest } from "@/db/schema/approval";
import { approvalChainInstance, approvalChainStageInstance } from "@/db/schema/approval-policy";
import {
	approvalWorkflowRollout,
	approvalWorkflow,
	approvalWorkflowStage,
	approvalStageAssignment,
	approvalWorkflowEvent,
	approvalWorkflowCommand,
	approvalRequesterProjection,
	approvalInboxProjection,
	approvalOutbox,
	approvalOutboxDelivery,
	approvalWorkflowMigrationIssue,
} from "@/db/schema/approval-workflow";
import { db } from "@/db";
db.insert(approvalRequest);
db.insert(approvalChainInstance);
db.insert(approvalChainStageInstance);
db.insert(approvalWorkflowRollout);
db.insert(approvalWorkflow);
db.insert(approvalWorkflowStage);
db.insert(approvalStageAssignment);
db.insert(approvalWorkflowEvent);
db.insert(approvalWorkflowCommand);
db.insert(approvalRequesterProjection);
db.insert(approvalInboxProjection);
db.insert(approvalOutbox);
db.insert(approvalOutboxDelivery);
db.insert(approvalWorkflowMigrationIssue);`;

		expect(
			(await analyzeApprovalWriteMutations(source, FILE_NAME)).map(
				({ table }) => table,
			),
		).toEqual([
			"approval_request",
			"approval_chain_instance",
			"approval_chain_stage_instance",
			"approval_workflow_rollout",
			"approval_workflow",
			"approval_workflow_stage",
			"approval_stage_assignment",
			"approval_workflow_event",
			"approval_workflow_command",
			"approval_requester_projection",
			"approval_inbox_projection",
			"approval_outbox",
			"approval_outbox_delivery",
			"approval_workflow_migration_issue",
		]);
	});

	it("models the exact chain-service updateRows helper through an alias", async () => {
		const source = `import { approvalChainStageInstance } from "@/db/schema/approval-policy";
import type { ApprovalDbService } from "@/lib/approvals/server/types";
async function updateRows(dbService: ApprovalDbService, table: unknown, values: unknown, where: unknown) {}
const writeRows = updateRows;
declare const dbService: ApprovalDbService;
writeRows(dbService, approvalChainStageInstance, values, where);`;

		expect(
			await analyzeApprovalWriteMutations(source, CHAIN_SERVICE_FILE_NAME),
		).toEqual([
			{
				column: 1,
				fileName: CHAIN_SERVICE_FILE_NAME,
				line: 6,
				operation: "update",
				table: "approval_chain_stage_instance",
			},
		]);
	});

	it("does not trust unrelated local or imported updateRows helpers", async () => {
		const localSource = `import { approvalRequest } from "@/db";
import type { ApprovalDbService } from "@/lib/approvals/server/types";
function updateRows(dbService: ApprovalDbService, table: unknown) {}
declare const dbService: ApprovalDbService;
updateRows(dbService, approvalRequest);`;
		const importedSource = `import { approvalRequest } from "@/db";
import { updateRows } from "@/lib/database/helpers";
import * as helpers from "@/lib/database/helpers";
import type { ApprovalDbService } from "@/lib/approvals/server/types";
declare const dbService: ApprovalDbService;
updateRows(dbService, approvalRequest);
helpers.updateRows(dbService, approvalRequest);`;

		expect(await analyzeApprovalWriteMutations(localSource, FILE_NAME)).toEqual([]);
		expect(await analyzeApprovalWriteMutations(importedSource, FILE_NAME)).toEqual(
			[],
		);
	});

	it("propagates protected tables through same-file function declarations", async () => {
		const source = `import { approvalRequest, db } from "@/db";
function remove(table: unknown) {
	db.delete(table);
}
remove(approvalRequest);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				line: 3,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("propagates conservatively through local functions, aliases, forwarding, and call sites", async () => {
		const source = `import { approvalOutbox, approvalWorkflow, db } from "@/db";
const insertRow = function (table: unknown) { db.insert(table); };
const updateRow = (table: unknown) => db.update(table);
const updateAlias = updateRow;
function forward(table: unknown) { updateAlias(table); }
insertRow(approvalOutbox);
insertRow(unrelatedTable);
forward(approvalWorkflow);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 47,
				fileName: FILE_NAME,
				line: 2,
				operation: "insert",
				table: "approval_outbox",
			},
			{
				column: 39,
				fileName: FILE_NAME,
				line: 3,
				operation: "update",
				table: "approval_workflow",
			},
		]);
	});

	it("does not trust imported helpers or unrelated local mutation methods", async () => {
		const source = `import { approvalRequest } from "@/db";
import { remove } from "./helpers";
function local(table: unknown) { formatter.delete(table); }
remove(approvalRequest);
local(approvalRequest);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
	});

	it("recognizes bound Drizzle mutation methods but not arbitrary bind calls", async () => {
		const source = `import { approvalOutbox, approvalRequest, approvalWorkflow, db } from "@/db";
const remove = db.delete.bind(db);
const insert = db.insert.bind(db);
const update = db.update.bind(db);
const unrelated = formatter.delete.bind(formatter);
remove(approvalRequest);
insert(approvalOutbox);
update(approvalWorkflow);
unrelated(approvalRequest);`;

		expect(
			(await analyzeApprovalWriteMutations(source, FILE_NAME)).map(
				({ operation, table }) => ({ operation, table }),
			),
		).toEqual([
			{ operation: "delete", table: "approval_request" },
			{ operation: "insert", table: "approval_outbox" },
			{ operation: "update", table: "approval_workflow" },
		]);
	});

	it("fails closed at the same-file helper call-analysis limit", async () => {
		const source = [
			'import { approvalRequest, db } from "@/db";',
			"function remove(table) { db.delete(table); }",
			...Array.from({ length: 4_097 }, () => "remove(approvalRequest);"),
		].join("\n");
		let error: unknown;

		try {
			await analyzeApprovalWriteMutations(source, FILE_NAME);
		} catch (caught) {
			error = caught;
		}

		expect(error).toMatchObject({
			cause: {
				code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
				limit: "typescript_helper_call_count",
			},
		});
	});

	it("tracks database receivers and SQL tags through supported aliases", async () => {
		const source = `import { db as database } from "@/db";
import { sql as drizzleSql } from "drizzle-orm";
import * as drizzle from "drizzle-orm";
const receiver = database;
const tag = drizzleSql;
const namespaceTag = drizzle.sql;
const raw = tag.raw;
receiver.execute(tag\`insert into approval_workflow_event (id) values ('event-1')\`);
namespaceTag\`update approval_workflow_command set status = 'claimed'\`;
raw("delete " + "from approval_inbox_projection");`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 22,
				fileName: FILE_NAME,
				line: 8,
				operation: "insert",
				table: "approval_workflow_event",
			},
			{
				column: 14,
				fileName: FILE_NAME,
				line: 9,
				operation: "update",
				table: "approval_workflow_command",
			},
			{
				column: 1,
				fileName: FILE_NAME,
				line: 10,
				operation: "delete",
				table: "approval_inbox_projection",
			},
		]);
	});

	it("tracks qualified NodePgDatabase types and aliased pg Pool construction", async () => {
		const source = `import type * as nodePg from "drizzle-orm/node-postgres";
import * as pg from "pg";
declare const database: nodePg.NodePgDatabase;
const pool = new pg.Pool();
const client = pool;
database.execute("update approval_workflow set version = version + 1");
client["query"]("delete from approval_request");`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 6,
				operation: "update",
				table: "approval_workflow",
			},
			{
				column: 1,
				fileName: FILE_NAME,
				line: 7,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it.each([
		[
			"named alias construction",
			`import { Client as PgClient } from "pg";
const client = new PgClient();
client.query("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"namespace construction",
			`import * as pg from "pg";
const client = new pg.Client();
client.query("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"typed declaration",
			`import type { Client as PgClient } from "pg";
declare const client: PgClient;
client.query("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"qualified typed declaration",
			`import type * as pg from "pg";
declare const client: pg.Client;
client.query("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"CommonJS named construction",
			`const { Client: PgClient } = require("pg");
const client = new PgClient();
client.query("delete from approval_request");`,
			"/repo/apps/webapp/scripts/client.cjs",
		],
		[
			"CommonJS namespace construction",
			`const pg = require("pg");
const client = new pg.Client();
client.query("delete from approval_request");`,
			"/repo/apps/webapp/scripts/client.cjs",
		],
		[
			"dynamic namespace construction",
			`const pg = await import("pg");
const client = new pg.Client();
client.query("delete from approval_request");`,
			"/repo/apps/webapp/scripts/client.mjs",
		],
	] as const)(
		"tracks a trusted pg Client receiver from %s",
		async (_name, source, fileName) => {
			expect(
				(await analyzeApprovalWriteMutations(source, fileName)).map(
					({ operation, table }) => ({ operation, table }),
				),
			).toEqual([{ operation: "delete", table: "approval_request" }]);
		},
	);

	it("does not trust pg Client names from unrelated sources", async () => {
		const source = `import { Client } from "unrelated-pg";
import * as pg from "unrelated-pg-namespace";
function LocalClient() {}
const importedClient = new Client();
const namespaceClient = new pg.Client();
const localClient = new LocalClient();
importedClient.query("delete from approval_request");
namespaceClient.query("delete from approval_request");
localClient.query("delete from approval_request");`;
		const commonJs = `const { Client } = require("unrelated-pg");
const client = new Client();
client.query("delete from approval_request");`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
		expect(
			await analyzeApprovalWriteMutations(
				commonJs,
				"/repo/apps/webapp/scripts/client.cjs",
			),
		).toEqual([]);
	});

	it.each([
		[
			"named alias factory",
			`import { drizzle as createDb } from "drizzle-orm/node-postgres";
import { approvalRequest } from "@/db";
const database = createDb(client);
database.delete(approvalRequest);`,
			FILE_NAME,
		],
		[
			"namespace factory",
			`import * as nodePg from "drizzle-orm/node-postgres";
import { approvalRequest } from "@/db";
const database = nodePg.drizzle(client);
database.delete(approvalRequest);`,
			FILE_NAME,
		],
		[
			"CommonJS factory",
			`const { drizzle: createDb } = require("drizzle-orm/node-postgres");
const { approvalRequest } = require("@/db");
const database = createDb(client);
database.delete(approvalRequest);`,
			"/repo/apps/webapp/scripts/database.cjs",
		],
		[
			"dynamic factory",
			`const { drizzle: createDb } = await import("drizzle-orm/node-postgres");
const { approvalRequest } = await import("@/db");
const database = createDb(client);
database.delete(approvalRequest);`,
			"/repo/apps/webapp/scripts/database.mjs",
		],
	] as const)(
		"tracks a locally constructed Drizzle receiver from a trusted %s",
		async (_name, source, fileName) => {
			expect(
				(await analyzeApprovalWriteMutations(source, fileName)).map(
					({ operation, table }) => ({ operation, table }),
				),
			).toEqual([{ operation: "delete", table: "approval_request" }]);
		},
	);

	it("does not trust local or unrelated drizzle factories", async () => {
		const source = `import { drizzle as importedDrizzle } from "unrelated-drizzle";
import * as unrelated from "unrelated-drizzle-namespace";
import { approvalRequest } from "@/db";
function drizzle() { return formatter; }
const localDatabase = drizzle(client);
const importedDatabase = importedDrizzle(client);
const namespaceDatabase = unrelated.drizzle(client);
localDatabase.delete(approvalRequest);
importedDatabase.delete(approvalRequest);
namespaceDatabase.delete(approvalRequest);`;
		const commonJs = `const { drizzle } = require("unrelated-drizzle");
const { approvalRequest } = require("@/db");
const database = drizzle(client);
database.delete(approvalRequest);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
		expect(
			await analyzeApprovalWriteMutations(
				commonJs,
				"/repo/apps/webapp/scripts/database.cjs",
			),
		).toEqual([]);
	});

	it.each([
		[
			"named alias factory",
			`import { drizzle as createDb } from "drizzle-orm/bun-sql";
import { approvalRequest } from "@/db";
const database = createDb(client);
database.delete(approvalRequest);`,
			FILE_NAME,
		],
		[
			"namespace factory",
			`import * as bunSql from "drizzle-orm/bun-sql";
import { approvalRequest } from "@/db";
const database = bunSql.drizzle(client);
database.delete(approvalRequest);`,
			FILE_NAME,
		],
		[
			"CommonJS factory",
			`const { drizzle: createDb } = require("drizzle-orm/bun-sql");
const { approvalRequest } = require("@/db");
const database = createDb(client);
database.delete(approvalRequest);`,
			"/repo/apps/webapp/scripts/database.cjs",
		],
		[
			"dynamic factory",
			`const { drizzle: createDb } = await import("drizzle-orm/bun-sql");
const { approvalRequest } = await import("@/db");
const database = createDb(client);
database.delete(approvalRequest);`,
			"/repo/apps/webapp/scripts/database.mjs",
		],
		[
			"BunSQLDatabase type",
			`import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
import { approvalRequest } from "@/db/schema/approval";
const database: BunSQLDatabase = makeDb();
database.delete(approvalRequest);`,
			FILE_NAME,
		],
		[
			"qualified BunSQLDatabase type",
			`import type * as bunSql from "drizzle-orm/bun-sql";
declare const database: bunSql.BunSQLDatabase;
database.execute("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"imported BunSQLDatabase type",
			`declare const database: import("drizzle-orm/bun-sql").BunSQLDatabase;
database.execute("delete from approval_request");`,
			FILE_NAME,
		],
	] as const)(
		"detects an approval write through a Drizzle bun-sql %s",
		async (_name, source, fileName) => {
			expect(
				(await analyzeApprovalWriteMutations(source, fileName)).map(
					({ operation, table }) => ({ operation, table }),
				),
			).toEqual([{ operation: "delete", table: "approval_request" }]);
		},
	);

	it.each([
		[
			"constructed SQL unsafe()",
			`import { SQL as BunSql } from "bun";
const client = new BunSql();
client.unsafe("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"namespace-constructed SQL unsafe()",
			`import * as bun from "bun";
const client = new bun.SQL();
client["unsafe"]("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"constructed SQL tagged template",
			`import { SQL } from "bun";
const client = new SQL();
await client\`delete from approval_request\`;`,
			FILE_NAME,
		],
		[
			"default sql tagged template",
			`import { sql } from "bun";
await sql\`delete from approval_request where id = \${id}\`;`,
			FILE_NAME,
		],
		[
			"default sql unsafe()",
			`import { sql as query } from "bun";
query.unsafe("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"SQL typed declaration",
			`import type { SQL } from "bun";
declare const client: SQL;
client.unsafe("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"qualified ReservedSQL type",
			`import type * as bun from "bun";
declare const client: bun.ReservedSQL;
await client\`delete from approval_request\`;`,
			FILE_NAME,
		],
		[
			"imported TransactionSQL type",
			`declare const tx: import("bun").TransactionSQL;
tx.unsafe("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"global Bun.SQL construction",
			`const client = new Bun.SQL();
client.unsafe("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"global Bun.sql tagged template",
			"await Bun.sql`delete from approval_request`;",
			FILE_NAME,
		],
		[
			"global Bun.SQL type",
			`declare const client: Bun.SQL;
client.unsafe("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"CommonJS construction",
			`const { SQL } = require("bun");
const client = new SQL();
client.unsafe("delete from approval_request");`,
			"/repo/apps/webapp/scripts/client.cjs",
		],
		[
			"dynamic namespace construction",
			`const bun = await import("bun");
const client = new bun.SQL();
client.unsafe("delete from approval_request");`,
			"/repo/apps/webapp/scripts/client.mjs",
		],
		[
			"reserve() connection",
			`import { sql } from "bun";
const reserved = await sql.reserve();
reserved.unsafe("delete from approval_request");`,
			FILE_NAME,
		],
		[
			"begin() transaction client",
			`import { sql } from "bun";
await sql.begin(async (tx) => {
	await tx\`delete from approval_request\`;
});`,
			FILE_NAME,
		],
		[
			"begin() transaction client with options",
			`import { SQL } from "bun";
const client = new SQL();
await client.begin("read write", (tx) => tx.unsafe("delete from approval_request"));`,
			FILE_NAME,
		],
		[
			"savepoint() client",
			`import { sql } from "bun";
await sql.begin(async (tx) => {
	await tx.savepoint(async (sp) => sp\`delete from approval_request\`);
});`,
			FILE_NAME,
		],
	] as const)(
		"detects an approval write through a Bun %s",
		async (_name, source, fileName) => {
			expect(
				(await analyzeApprovalWriteMutations(source, fileName)).map(
					({ operation, table }) => ({ operation, table }),
				),
			).toEqual([{ operation: "delete", table: "approval_request" }]);
		},
	);

	it("does not trust Bun SQL names from unrelated sources or shadowed globals", async () => {
		const source = `import { SQL, sql } from "unrelated-bun";
import * as bun from "unrelated-bun-namespace";
import { drizzle } from "unrelated-drizzle/bun-sql";
import { approvalRequest } from "@/db";
const Bun = { SQL: class {}, sql: (strings: TemplateStringsArray) => strings };
const importedClient = new SQL();
const namespaceClient = new bun.SQL();
const shadowedClient = new Bun.SQL();
importedClient.unsafe("delete from approval_request");
namespaceClient.unsafe("delete from approval_request");
shadowedClient.unsafe("delete from approval_request");
await sql\`delete from approval_request\`;
await Bun.sql\`delete from approval_request\`;
drizzle(client).delete(approvalRequest);`;
		const commonJs = `const { SQL } = require("unrelated-bun");
const client = new SQL();
client.unsafe("delete from approval_request");`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
		expect(
			await analyzeApprovalWriteMutations(commonJs, "/repo/apps/webapp/scripts/client.cjs"),
		).toEqual([]);
	});

	it("keeps trusted typed database provenance across an opaque initializer", async () => {
		const source = `import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { approvalRequest } from "@/db/schema/approval";
const database: NodePgDatabase = makeDb();
database.delete(approvalRequest);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 4,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("tracks destructuring assignment aliases and every target of a chained assignment", async () => {
		const source = `import * as schema from "@/db/schema";
import { db } from "@/db";
let outbox;
let first;
let second;
({ approvalOutbox: outbox } = schema);
first = second = schema.approvalRequest;
db.delete(outbox);
db.update(first);
db.delete(second);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 8,
				operation: "delete",
				table: "approval_outbox",
			},
			{
				column: 1,
				fileName: FILE_NAME,
				line: 9,
				operation: "update",
				table: "approval_request",
			},
			{
				column: 1,
				fileName: FILE_NAME,
				line: 10,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("tracks a shorthand destructuring assignment alias", async () => {
		const source = `import * as schema from "@/db/schema";
import { db } from "@/db";
let approvalRequest;
({ approvalRequest } = schema);
db.delete(approvalRequest);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				line: 5,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it.each([
		[
			"try/catch",
			`try { table = approvalRequest; }
catch { table = otherTable; }`,
		],
		[
			"switch",
			`switch (choice) {
	case "protected": table = approvalRequest; break;
	default: table = otherTable;
}`,
		],
		["short-circuit expression", "condition && (table = otherTable);"],
		[
			"conditional expression",
			"condition ? (table = approvalRequest) : (table = otherTable);",
		],
	] as const)(
		"preserves possible protected provenance across %s writes",
		async (_name, writes) => {
			const startsProtected = _name === "short-circuit expression";
			const source = `import { approvalRequest, db } from "@/db";
let table = ${startsProtected ? "approvalRequest" : "otherTable"};
${writes}
db.delete(table);`;
			const result = await analyzeApprovalWriteMutations(source, FILE_NAME);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				operation: "delete",
				table: "approval_request",
			});
		},
	);

	it("tracks database-service type aliases and destructured db parameters", async () => {
		const source = `import type { ApprovalDbService } from "@/lib/approvals/server/types";
type Service = ApprovalDbService;
function mutate({ db: connection }: Service) {
	connection.execute("insert into approval_workflow_command (id) values ('command-1')");
}
function unrelated({ db }: { db: { execute(value: string): unknown } }) {
	db.execute("delete from approval_request");
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				line: 4,
				operation: "insert",
				table: "approval_workflow_command",
			},
		]);
	});

	it("tracks a nested database receiver from an exact ApprovalDbService parameter", async () => {
		const source = `import { approvalRequest } from "@/db/schema";
import type { ApprovalDbService } from "@/lib/approvals/server/types";
function cancelLegacyApprovalRows(dbService: ApprovalDbService) {
	dbService.db.delete(approvalRequest);
}
function unrelated(service: { db: { delete(table: unknown): unknown } }) {
	service.db.delete(approvalRequest);
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				line: 4,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("tracks a database receiver asserted as the exact imported database type", async () => {
		const source = `import { db } from "@/db";
import { approvalRequest } from "@/db/schema";
import type { ApprovalDbService } from "@/lib/approvals/server/types";
function mutate(context: { dbService: ApprovalDbService }) {
	const database = context.dbService.db as typeof db;
	database.delete(approvalRequest);
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				line: 6,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("tracks receivers typed by exact trusted transaction exports", async () => {
		const fileName = "/repo/apps/webapp/src/lib/time-tracking/fixture.ts";
		const source = `import { approvalRequest } from "@/db/schema";
import type { DatabaseTransaction } from "@/lib/approvals/escalation/transfer-context";
import type { WorkTransactionContext } from "./web-clock-out-transaction";
import type { WorkTransactionClient, WorkTransactionScope as Scope } from "./work-transaction";
function scoped(tx: Scope["db"]) {
	tx.delete(approvalRequest);
}
function context({ db }: WorkTransactionContext) {
	db.delete(approvalRequest);
}
function client(tx: WorkTransactionClient) {
	tx.delete(approvalRequest);
}
function escalation(tx: DatabaseTransaction) {
	tx.delete(approvalRequest);
}
function imported(scope: import("@/lib/time-tracking/work-transaction").WorkTransactionScope) {
	scope.db.delete(approvalRequest);
}`;

		expect(await analyzeApprovalWriteMutations(source, fileName)).toEqual(
			[6, 9, 12, 15, 18].map((line) => ({
				column: 2,
				fileName,
				line,
				operation: "delete",
				table: "approval_request",
			})),
		);
	});

	it("tracks receivers typed by a union with a database receiver member", async () => {
		const source = `import { db } from "@/db";
import { approvalRequest } from "@/db/schema";
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Transaction;
function viaAlias(executor: Executor) {
	executor.delete(approvalRequest);
}
function optional(executor: Transaction | undefined) {
	executor?.delete(approvalRequest);
}
function unrelated(executor: { delete(table: unknown): unknown } | null) {
	executor?.delete(approvalRequest);
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual(
			[6, 9].map((line) => ({
				column: 2,
				fileName: FILE_NAME,
				line,
				operation: "delete",
				table: "approval_request",
			})),
		);
	});

	it("does not trust transaction lookalike exports, modules, or scope members", async () => {
		const fileName = "/repo/apps/webapp/src/lib/time-tracking/fixture.ts";
		const source = `import { approvalRequest } from "@/db/schema";
import type { WorkTransactionContext } from "@/lib/approvals/escalation/transfer-context";
import type { WorkTransactionScope as Lookalike } from "@/lib/time-tracking/work-transactions";
import type { DatabaseTransaction } from "./transfer-context";
import type { WorkTransactionAdmission, WorkTransactionScope } from "./work-transaction";
function misplaced(scope: WorkTransactionContext) {
	scope.db.delete(approvalRequest);
}
function lookalike(scope: Lookalike) {
	scope.db.delete(approvalRequest);
}
function relative(tx: DatabaseTransaction) {
	tx.delete(approvalRequest);
}
function admission(tx: WorkTransactionAdmission) {
	tx.delete(approvalRequest);
}
function member(scope: WorkTransactionScope) {
	scope.admission.delete(approvalRequest);
}`;

		expect(await analyzeApprovalWriteMutations(source, fileName)).toEqual([]);
	});

	it.each([
		[
			"ImportTypeNode NodePgDatabase",
			`import { approvalRequest } from "@/db";
declare const database: import("drizzle-orm/node-postgres").NodePgDatabase;
database.delete(approvalRequest);`,
			"delete",
			"approval_request",
		],
		[
			"qualified pg.Pool",
			`import type * as pg from "pg";
declare const pool: pg.Pool;
pool.query("update approval_workflow set version = version + 1");`,
			"update",
			"approval_workflow",
		],
		[
			"qualified pg.PoolClient",
			`import type * as pg from "pg";
declare const client: pg.PoolClient;
client.query("delete from approval_request");`,
			"delete",
			"approval_request",
		],
	] as const)(
		"tracks a trusted %s receiver declaration",
		async (_name, source, operation, table) => {
			const result = await analyzeApprovalWriteMutations(source, FILE_NAME);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({ operation, table });
		},
	);

	it("substitutes a protected table into direct SQL passed to a trusted client", async () => {
		const source = `import type { PoolClient } from "pg";
import { approvalRequest } from "@/db";
declare const client: PoolClient;
client.query(\`
  delete from \${approvalRequest}
\`);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 3,
				fileName: FILE_NAME,
				line: 5,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("substitutes protected table provenance into constant SQL tags", async () => {
		const source = `import { approvalOutbox, db } from "@/db";
import { sql } from "drizzle-orm";
const action = "insert into";
db.execute(sql\`\${action} \${approvalOutbox} (id) values ('outbox-1')\`);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 18,
				fileName: FILE_NAME,
				line: 4,
				operation: "insert",
				table: "approval_outbox",
			},
		]);
	});

	it.each([
		[
			"assignment",
			`import { db, timeEntry } from "@/db";
import { sql } from "drizzle-orm";
declare const assignment: string;
db.execute(sql\`update \${timeEntry} set \${assignment} where id = 'entry-1'\`);`,
			"update",
		],
		[
			"insert column list",
			`import { db } from "@/db";
declare const columns: string;
db.execute(\`insert into time_entry (\${columns}) values ('value')\`);`,
			"insert",
		],
		[
			"correction semantic",
			`import { db } from "@/db";
declare const entryType: string;
db.execute(\`insert into time_entry (type) values ('\${entryType}')\`);`,
			"insert",
		],
	] as const)(
		"fails closed when dynamic raw SQL controls a protected source %s",
		async (_name, source, operation) => {
			expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
				expect.objectContaining({
					operation,
					table: "time_entry",
					uncertainty: "dynamic_sql",
				}),
			]);
		},
	);

	it.each([
		[
			"assignment",
			`import { db } from "@/db";
declare const assignment: string;
db.execute("update time_entry set " + assignment + " where id = 'entry-1'");`,
			"update",
		],
		[
			"column list alias",
			`import { db } from "@/db";
declare const columns: string;
const statement = "insert into time_entry (" + columns + ") values ('value')";
db.execute(statement);`,
			"insert",
		],
		[
			"correction semantic",
			`import { db } from "@/db";
declare const entryType: string;
db.execute("insert into time_entry (type) values ('" + entryType + "')");`,
			"insert",
		],
	] as const)(
		"fails closed for concatenated protected source SQL %s",
		async (_name, source, operation) => {
			expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
				expect.objectContaining({
					operation,
					table: "time_entry",
					uncertainty: "dynamic_sql",
				}),
			]);
		},
	);

	it("does not mark ordinary dynamic SQL values as unresolved structure", async () => {
		const source = `import { db } from "@/db";
declare const workflowId: string;
declare const note: string;
db.execute(\`update work_period set approval_workflow_id = '\${workflowId}' where id = 'period-1'\`);
db.execute(\`update work_period set updated_at = '\${note}' where id = 'period-1'\`);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				columns: ["approval_workflow_id"],
				operation: "update",
				table: "work_period",
			}),
		]);
		expect(
			(await analyzeApprovalWriteMutations(source, FILE_NAME))[0],
		).not.toHaveProperty("uncertainty");
	});

	it("does not report shadowed imports, unrelated tables, helpers, or receivers", async () => {
		const source = `import { approvalRequest, db } from "@/db";
function shadowed(approvalRequest: unknown) {
	db.delete(approvalRequest);
}
formatter.insert(approvalRequest);
db.update(approvalRequests);
updateRows(otherService, approvalRequest, values, where);
function updateRows() {}
const approvalOutbox = unrelatedTable;
db.delete(approvalOutbox);`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([]);
	});

	it("returns deterministic source ordering for repeated tagged SQL mutations", async () => {
		const source = `import { sql } from "drizzle-orm";
sql\`delete from approval_outbox_delivery; insert into approval_outbox_delivery (id) values ('one'); delete from approval_outbox_delivery\`;`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 5,
				fileName: FILE_NAME,
				line: 2,
				operation: "delete",
				table: "approval_outbox_delivery",
			},
			{
				column: 43,
				fileName: FILE_NAME,
				line: 2,
				operation: "insert",
				table: "approval_outbox_delivery",
			},
			{
				column: 101,
				fileName: FILE_NAME,
				line: 2,
				operation: "delete",
				table: "approval_outbox_delivery",
			},
		]);
	});

	it("returns mutation-specific multiline raw SQL locations without collapsing repeats", async () => {
		const source = [
			'import { sql } from "drizzle-orm";',
			"sql`",
			"select 1;",
			"  update approval_workflow set version = 2;",
			"delete from approval_request;",
			"  update approval_workflow set version = 3;",
			"`;",
		].join("\n");

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 3,
				fileName: FILE_NAME,
				line: 4,
				operation: "update",
				table: "approval_workflow",
			},
			{
				column: 1,
				fileName: FILE_NAME,
				line: 5,
				operation: "delete",
				table: "approval_request",
			},
			{
				column: 3,
				fileName: FILE_NAME,
				line: 6,
				operation: "update",
				table: "approval_workflow",
			},
		]);
	});

	it("maps cooked template offsets back to exact raw source positions", async () => {
		const source = [
			'import { sql } from "drizzle-orm";',
			"sql`select '\\u{1F600}';",
			"  update approval_workflow set version = 2;",
			"`;",
		].join("\n");

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 3,
				fileName: FILE_NAME,
				line: 3,
				operation: "update",
				table: "approval_workflow",
			},
		]);
	});

	it("maps escaped sql.raw template offsets to exact raw source positions", async () => {
		const source = [
			'import { sql } from "drizzle-orm";',
			"sql.raw(`select '\\u{1F600}';",
			"  delete from approval_request;",
			"`);",
		].join("\n");

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			{
				column: 3,
				fileName: FILE_NAME,
				line: 3,
				operation: "delete",
				table: "approval_request",
			},
		]);
	});

	it("fails closed on malformed TypeScript", async () => {
		await expect(analyzeApprovalWriteMutations(
				'import { db } from "@/db"; db.delete(',
				FILE_NAME,
			),
		).rejects.toThrowError(/analysis parse error/);
	});

	it("fails closed with location and a dedicated cause at constant-analysis limits", async () => {
		const source = [
			'import { sql } from "drizzle-orm";',
			'const sql0 = "delete from approval_request";',
			...Array.from(
				{ length: 128 },
				(_, index) => `const sql${index + 1} = sql${index};`,
			),
			"sql.raw(sql128);",
		].join("\n");
		let error: unknown;

		try {
			await analyzeApprovalWriteMutations(source, FILE_NAME);
		} catch (caught) {
			error = caught;
		}

		expect(error).toMatchObject({
			cause: {
				code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
				limit: "constant_evaluator_depth",
			},
			message: expect.stringContaining(`${FILE_NAME}:131:1`),
		});
	});

	it.each([
		[
			"template variant count",
			`import { sql } from "drizzle-orm";
import { approvalRequest, approvalOutbox, approvalWorkflow, approvalWorkflowEvent } from "@/db";
let table = approvalRequest;
if (a) table = approvalOutbox;
if (b) table = approvalWorkflow;
if (c) table = approvalWorkflowEvent;
sql\`select \${table}, \${table}, \${table}, \${table}, \${table}\`;`,
			"template_variant_count",
		],
		[
			"aggregate expanded SQL length",
			[
				'import { sql } from "drizzle-orm";',
				'const text0 = "x";',
				...Array.from(
					{ length: 16 },
					(_, index) => `const text${index + 1} = text${index} + text${index};`,
				),
				"sql`select $" + "{text16}`;",
			].join("\n"),
			"template_expanded_sql_length",
		],
	] as const)("fails closed at the %s", async (_name, source, limit) => {
		let error: unknown;
		try {
			await analyzeApprovalWriteMutations(source, FILE_NAME);
		} catch (caught) {
			error = caught;
		}

		expect(error).toMatchObject({
			cause: {
				code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
				limit,
			},
		});
	});

	it.each([20, 24] as const)(
		"rejects a %i-level doubled constant before constructing its expansion",
		async (level) => {
			const source = [
				'import { sql } from "drizzle-orm";',
				'const text0 = "x";',
				...Array.from(
					{ length: level },
					(_, index) => `const text${index + 1} = text${index} + text${index};`,
				),
				`sql.raw("delete from approval_request where id = '" + text${level} + "'");`,
			].join("\n");
			let error: unknown;

			try {
				await analyzeApprovalWriteMutations(source, FILE_NAME);
			} catch (caught) {
				error = caught;
			}

			expect(error).toMatchObject({
				cause: {
					code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
					limit: "constant_evaluator_output_length",
				},
			});
		},
	);

	it("fails closed after a small deterministic reaching-write budget", async () => {
		const source = [
			'import { approvalRequest, db } from "@/db";',
			"let table = unrelatedTable;",
			...Array.from(
				{ length: 257 },
				(_, index) => `if (condition${index}) table = approvalRequest;`,
			),
			"db.delete(table);",
		].join("\n");
		let error: unknown;

		try {
			await analyzeApprovalWriteMutations(source, FILE_NAME);
		} catch (caught) {
			error = caught;
		}

		expect(error).toMatchObject({
			cause: {
				code: "APPROVAL_WRITE_BOUNDARY_ANALYSIS_LIMIT",
				limit: "typescript_reaching_write_count",
			},
		});
	});

	it("handles thousands of prior writes and uses within a practical bound", async () => {
		const source = (writes: number, uses: number) =>
			[
				'import { approvalRequest, db } from "@/db";',
				"let table = unrelatedTable;",
				...Array.from(
					{ length: writes },
					(_, index) =>
						`table = ${index === writes - 1 ? "approvalRequest" : "unrelatedTable"};`,
				),
				...Array.from({ length: uses }, () => "db.delete(table);"),
			].join("\n");
		const reachingWritesVisited = async (writes: number, uses: number) => {
			const work: ApprovalWriteAnalysisWork = { reachingWritesVisited: 0 };
			expect(await analyzeApprovalWriteMutations(source(writes, uses), FILE_NAME, work)).toHaveLength(uses);
			return work.reachingWritesVisited;
		};

		// The bound is the analyzer's work, counted, not timed: elapsed time measured how
		// busy the machine was (1 s alone, 4-7 s beside a parallel run). Each use finds its
		// reaching write by binary search and stops at the first unconditional write, so the
		// visits per use grow with log2(writes); pairing every use with every write would
		// make them grow with the writes themselves.
		const base = await reachingWritesVisited(750, 125);
		// Four times the writes: per-use work grows by about log2(4) probes (measured 3,000
		// -> 3,500 visits), where a scan of prior writes would quadruple it.
		expect(await reachingWritesVisited(3_000, 125) / base).toBeLessThan(1.5);
		// Four times the uses: four times the work, no more.
		expect(await reachingWritesVisited(750, 500)).toBeLessThanOrEqual(4 * base);
		// Both at once, as the case is named: 14,000 visits, where pairing would be 16x base.
		expect(await reachingWritesVisited(3_000, 500) / base).toBeLessThan(6);
	}, 60_000);
});

async function withApprovalWriteTree(
	files: Readonly<Record<string, string>>,
	run: (workspaceRoot: string) => void | Promise<void>,
): Promise<void> {
	const workspaceRoot = mkdtempSync(join(tmpdir(), "approval-write-boundary-"));
	try {
		for (const [relativePath, source] of Object.entries(files)) {
			const fileName = join(workspaceRoot, relativePath);
			mkdirSync(dirname(fileName), { recursive: true });
			writeFileSync(fileName, source);
		}
		await run(workspaceRoot);
	} finally {
		expect(dirname(resolve(workspaceRoot))).toBe(resolve(tmpdir()));
		expect(basename(workspaceRoot)).toMatch(/^approval-write-boundary-/);
		rmSync(workspaceRoot, { force: true, recursive: true });
	}
}

const WORKFLOW_INSERT = `import { approvalWorkflow, db } from "@/db";
db.insert(approvalWorkflow).values({});`;

describe("approval write boundary production ownership", () => {
	it("analyzes every admitted candidate in one native program batch", async () => {
		await withApprovalWriteTree(
			{
				"src/a-protected.ts": WORKFLOW_INSERT,
				"src/harmless.ts": "formatter.delete(localTable);",
				"src/plausible.ts": 'const table = "approval_workflow";',
				"src/z-protected.ts":
					'import { approvalRequest, db } from "@/db";\ndb.delete(approvalRequest);',
			},
			async (workspaceRoot) => {
				const withNativeProgram = vi.spyOn(
					nativeSourceAnalysis,
					"withNativeProgram",
				);
				try {
					const findings = await scanApprovalWriteBoundary({
						roots: ["src"],
						workspaceRoot,
					});
					expect(findings.map(({ path }) => path)).toEqual([
						"src/a-protected.ts",
						"src/z-protected.ts",
					]);
					expect(withNativeProgram).toHaveBeenCalledTimes(1);
					const batchSources = withNativeProgram.mock.calls[0]?.[0];
					expect(
						[...(batchSources?.keys() ?? [])].map((fileName) =>
							relative(workspaceRoot, fileName).replace(/\\/g, "/"),
						),
					).toEqual(["src/a-protected.ts", "src/z-protected.ts"]);
				} finally {
					withNativeProgram.mockRestore();
				}
			},
		);
	});

	it("fails closed when a configured root is a symlink", async () => {
		await withApprovalWriteTree(
			{ "outside/unowned.ts": WORKFLOW_INSERT },
			async (containerRoot) => {
				const workspaceRoot = join(containerRoot, "workspace");
				mkdirSync(workspaceRoot);
				symlinkSync(
					join(containerRoot, "outside"),
					join(workspaceRoot, "linked-src"),
					process.platform === "win32" ? "junction" : "dir",
				);
				expect(
					lstatSync(join(workspaceRoot, "linked-src")).isSymbolicLink(),
				).toBe(true);

				expect(
					await scanApprovalWriteBoundary({
						roots: ["linked-src"],
						workspaceRoot,
					}),
				).toEqual([
					{
						column: 0,
						detail:
							"Configured approval write boundary root is a symbolic link.",
						error: "root",
						kind: "error",
						line: 0,
						path: "linked-src",
					},
				]);
				expect(
					readFileSync(join(containerRoot, "outside/unowned.ts"), "utf8"),
				).toBe(WORKFLOW_INSERT);
			},
		);
	});

	it("fails closed before parsing a source over the per-file byte limit", async () => {
		await withApprovalWriteTree({}, async (workspaceRoot) => {
			const fileName = join(workspaceRoot, "src/oversized.ts");
			mkdirSync(dirname(fileName), { recursive: true });
			writeFileSync(fileName, "");
			truncateSync(fileName, 2 * 1024 * 1024 + 1);

			expect(
				await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
			).toEqual([
				{
					column: 0,
					detail:
						"Approval write boundary per-file byte limit exceeded: 2097152.",
					error: "analysis",
					kind: "error",
					line: 0,
					path: "src/oversized.ts",
				},
			]);
		});
	});

	it("fails closed before parsing when the total source byte limit is exceeded", async () => {
		await withApprovalWriteTree({}, async (workspaceRoot) => {
			for (let index = 0; index < 25; index += 1) {
				const fileName = join(workspaceRoot, "src", `${index}.ts`);
				mkdirSync(dirname(fileName), { recursive: true });
				writeFileSync(fileName, "");
				truncateSync(fileName, 2 * 1024 * 1024);
			}

			expect(
				await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
			).toEqual([
				{
					column: 0,
					detail:
						"Approval write boundary total source byte limit exceeded: 50331648.",
					error: "traversal",
					kind: "error",
					line: 0,
					path: ".",
				},
			]);
		});
	});

	it("fails closed before parsing when the production file-count limit is exceeded", {
		timeout: 30_000,
	}, async () => {
		await withApprovalWriteTree({}, async (workspaceRoot) => {
			const sourceRoot = join(workspaceRoot, "src");
			mkdirSync(sourceRoot, { recursive: true });
			for (let index = 0; index < 6_145; index += 1) {
				writeFileSync(join(sourceRoot, `${index}.ts`), "");
			}

			expect(
				await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
			).toEqual([
				{
					column: 0,
					detail:
						"Approval write boundary production file-count limit exceeded: 6144.",
					error: "traversal",
					kind: "error",
					line: 0,
					path: ".",
				},
			]);
		});
	});

	it("still detects an unowned write at the admitted production file capacity", { timeout: 15_000 }, async () => {
		await withApprovalWriteTree({ "src/unowned.ts": WORKFLOW_INSERT }, async (workspaceRoot) => {
			const sourceRoot = join(workspaceRoot, "src");
			for (let index = 0; index < 6_143; index += 1) writeFileSync(join(sourceRoot, `${index}.ts`), "");
			expect(await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot })).toEqual([
				expect.objectContaining({ kind: "mutation", operation: "insert", path: "src/unowned.ts", table: "approval_workflow" }),
			]);
		});
	});

	it("detects approval writes through Bun.SQL and Drizzle bun-sql in a repository scan", async () => {
		const files = {
			"scripts/bun-unsafe.ts": `import { SQL } from "bun";
const client = new SQL();
client.unsafe("delete from approval_request");`,
			"scripts/bun-tag.ts": `import { sql } from "bun";
await sql\`update approval_workflow set version = 2\`;`,
			"scripts/bun-global.ts": "await Bun.sql`delete from approval_outbox`;",
			"scripts/bun-sql-drizzle.ts": `import { drizzle } from "drizzle-orm/bun-sql";
import { approvalRequest } from "@/db";
drizzle(client).delete(approvalRequest);`,
		} as const;

		await withApprovalWriteTree(files, async (workspaceRoot) => {
			expect(
				(await scanApprovalWriteBoundary({ roots: ["scripts"], workspaceRoot })).map(
					({ operation, path, table }) => ({ operation, path, table }),
				),
			).toEqual([
				{ operation: "delete", path: "scripts/bun-global.ts", table: "approval_outbox" },
				{ operation: "delete", path: "scripts/bun-sql-drizzle.ts", table: "approval_request" },
				{ operation: "update", path: "scripts/bun-tag.ts", table: "approval_workflow" },
				{ operation: "delete", path: "scripts/bun-unsafe.ts", table: "approval_request" },
			]);
		});
	});

	it("detects an exact constant-composed SQL mutation", async () => {
		const source = `import { sql } from "drizzle-orm";
const operation = "del" + "ete";
const target = "approval_" + "request";
const statement = operation + " fr" + "om " + target + " where id = 'request-1'";
sql.raw(statement);`;

		await withApprovalWriteTree(
			{ "scripts/composed.mjs": source },
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["scripts"], workspaceRoot }),
				).toEqual([
					{
						column: 1,
						kind: "mutation",
						line: 5,
						operation: "delete",
						path: "scripts/composed.mjs",
						table: "approval_request",
					},
				]);
			},
		);
	});

	it("matches single-source analysis when protected SQL table names are split across constants", async () => {
		const files = {
			"scripts/split-db-execute.ts": `import { db } from "@/db";
		const operation = "upd" + "ate";
		const target = "appro" + "val_workflow";
		const statement = operation + " " + target + " set version = 2";
		db.execute(statement);`,
			"scripts/split-pg-query.ts": `import { Pool } from "pg";
		const client = new Pool();
		const operation = "del" + "ete";
		const target = "appro" + "val_request";
		client.query(operation + " from " + target);`,
			"scripts/split-sql-alias.ts": `import { sql as drizzleSql } from "drizzle-orm";
		const operation = "upd" + "ate";
		const prefix = "appro";
		const suffix = "val_outbox";
		const target = prefix + suffix;
		const statement = \`\${operation} \${target} set payload = '{}'\`;
		const raw = drizzleSql.raw;
		raw(statement);`,
			"scripts/split-sql-raw.ts": `import { sql } from "drizzle-orm";
		const operation = "del" + "ete";
		const target = "appro" + "val_request";
		sql.raw(operation + " from " + target);`,
			"scripts/split-sql-tag.ts": `import { sql as query } from "drizzle-orm";
		const operation = "del" + "ete";
		const target = "appro" + "val_request";
		query\`\${operation} from \${target}\`;`,
		} as const;

		await withApprovalWriteTree(files, async (workspaceRoot) => {
			const expected = (
				await Promise.all(
					Object.entries(files).map(async ([path, source]) =>
						(await analyzeApprovalWriteMutations(source, join(workspaceRoot, path))).map(
							({ fileName: _fileName, ...mutation }) => ({
								...mutation,
								kind: "mutation" as const,
								path,
							}),
						),
					),
				)
			).flat();

			expect(expected).toHaveLength(5);
			const withNativeProgram = vi.spyOn(
				nativeSourceAnalysis,
				"withNativeProgram",
			);
			try {
				expect(
					await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
				).toEqual(expected);
				expect(withNativeProgram).toHaveBeenCalledTimes(1);
				expect(withNativeProgram.mock.calls[0]?.[0].size).toBe(5);
			} finally {
				withNativeProgram.mockRestore();
			}
		});
	});

	it.each([
		[
			"escaped delete method",
			String.raw`import { db, approvalWorkflowEvent } from "@/db";
db.d\u0065lete(approvalWorkflowEvent);`,
		],
		[
			"escaped table export",
			String.raw`import { db, approvalW\u006frkflowEvent as eventTable } from "@/db";
db.delete(eventTable);`,
		],
		[
			"escaped update method",
			String.raw`import { db, approvalWorkflowEvent } from "@/db";
db.upd\u0061te(approvalWorkflowEvent).set({});`,
		],
		[
			"escaped insert method",
			String.raw`import { db, approvalWorkflowEvent } from "@/db";
db.ins\u0065rt(approvalWorkflowEvent).values({});`,
		],
		[
			"escaped execute method",
			String.raw`import { db } from "@/db";
db.exec\u0075te("delete from approval_workflow_event");`,
		],
		[
			"escaped query method",
			String.raw`import { Client } from "pg";
const client = new Client();
client.qu\u0065ry("delete from approval_workflow_event");`,
		],
		[
			"escaped raw alias",
			String.raw`import { sql } from "drizzle-orm";
const { r\u0061w: run } = sql;
run("delete from approval_workflow_event");`,
		],
		[
			"escaped SQL tag alias",
			`${String.raw`import { s\u0071l as query } from "drizzle-orm";`}\nquery\`delete from approval_workflow_event\`;`,
		],
	] as const)("matches independent analysis for an %s", async (_name, source) => {
		await withApprovalWriteTree(
			{ "scripts/escaped-identifier.ts": source },
			async (workspaceRoot) => {
				const path = "scripts/escaped-identifier.ts";
				const expected = (await analyzeApprovalWriteMutations(
					source,
					join(workspaceRoot, path),
				)).map(({ fileName: _fileName, ...mutation }) => ({
					...mutation,
					kind: "mutation" as const,
					path,
				}));

				expect(expected.length).toBeGreaterThan(0);
				expect(
					await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
				).toEqual(expected);
			},
		);
	});

	it.each([
		[
			"block comment between dot and property",
			`import { db, approvalWorkflowEvent } from "@/db";
db./* mutation */delete(approvalWorkflowEvent);`,
		],
		[
			"block comments between receiver, dot, and property",
			`import { db, approvalWorkflowEvent } from "@/db";
db/* receiver */./* mutation */delete(approvalWorkflowEvent);`,
		],
		[
			"line comment between receiver and dot",
			`import { db, approvalWorkflowEvent } from "@/db";
db // receiver
  .delete(approvalWorkflowEvent);`,
		],
		[
			"line comment between dot and property",
			`import { db, approvalWorkflowEvent } from "@/db";
db. // mutation
  delete(approvalWorkflowEvent);`,
		],
		[
			"block comment between bracket and string property",
			`import { db, approvalWorkflowEvent } from "@/db";
db[/* mutation */"delete"](approvalWorkflowEvent);`,
		],
		[
			"line comment between bracket and string property",
			`import { db, approvalWorkflowEvent } from "@/db";
db[ // mutation
  "delete"](approvalWorkflowEvent);`,
		],
		[
			"comments around bracket and string property",
			`import { db, approvalWorkflowEvent } from "@/db";
db/* receiver */[/* open */"delete"/* close */](approvalWorkflowEvent);`,
		],
		[
			"block comment between property and call parenthesis",
			`import { db } from "@/db";
db.execute/* call */("delete from approval_workflow_event");`,
		],
		[
			"line comment between property and call parenthesis",
			`import { db } from "@/db";
db.execute // call
  ("delete from approval_workflow_event");`,
		],
		[
			"comments across a query property and call",
			`import { Client } from "pg";
const client = new Client();
client. /* property */ query /* call */ ("delete from approval_workflow_event");`,
		],
		[
			"comments across a raw property and call",
			`import { sql } from "drizzle-orm";
sql./* property */raw/* call */("delete from approval_workflow_event");`,
		],
		[
			"block comment between SQL tag and backtick",
			`import { sql as query } from "drizzle-orm";
query/* tag */\`delete from approval_workflow_event\`;`,
		],
		[
			"line comment between SQL tag and backtick",
			`import { sql as query } from "drizzle-orm";
query // tag
  \`delete from approval_workflow_event\`;`,
		],
		[
			"Unicode-escaped delete property with comments",
			String.raw`import { db, approvalWorkflowEvent } from "@/db";
db./* mutation */d\u0065lete/* call */(approvalWorkflowEvent);`,
		],
		[
			"Unicode-escaped execute property with comments",
			String.raw`import { db } from "@/db";
db./* mutation */exec\u0075te/* call */("delete from approval_workflow_event");`,
		],
		[
			"Unicode-escaped SQL tag alias with comments",
			`${String.raw`import { s\u0071l as query } from "drizzle-orm";`}\nquery/* tag */\`delete from approval_workflow_event\`;`,
		],
	] as const)(
		"matches independent analysis for JavaScript trivia: %s",
		async (_name, source) => {
			await withApprovalWriteTree(
				{ "scripts/trivia.js": source },
				async (workspaceRoot) => {
					const path = "scripts/trivia.js";
					const expected = (await analyzeApprovalWriteMutations(
						source,
						join(workspaceRoot, path),
					)).map(({ fileName: _fileName, ...mutation }) => ({
						...mutation,
						kind: "mutation" as const,
						path,
					}));

					expect(expected.length).toBeGreaterThan(0);
					expect(
						await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
					).toEqual(expected);
				},
			);
		},
	);

	it.each([
		["direct SQL", `db.execute("delete from approval_request");`],
		[
			"reversed declaration order",
			`const table = "approval_" + "request";
const operation = "del" + "ete";
db.execute(operation + " from " + table);`,
		],
		[
			"one-character fragments",
			`const operation = "d" + "e" + "l" + "e" + "t" + "e";
const table = "a" + "p" + "p" + "r" + "o" + "v" + "a" + "l" + "_" + "r" + "e" + "q" + "u" + "e" + "s" + "t";
db.execute(operation + " from " + table);`,
		],
		[
			"template spans",
			`const operation = "upd" + "ate";
const table = "approval_" + "workflow";
db.execute(\`\${operation} \${table} set version = 2\`);`,
		],
		[
			"aliases and parentheses",
			`const operation = (("ins" + "ert"));
const target = ("approval_" + "outbox");
const alias = target;
db.execute((operation + " into " + alias + " default values"));`,
		],
		[
			"escaped underscores and quotes",
			`const operation = "del\\x65te";
const table = 'approval\\x5frequest';
db.execute(operation + " from \\"" + table + "\\"");`,
		],
		[
			"comments between fragments",
			`const operation = "del" /* operation */ + "ete";
const table = "approval_" // table prefix
	+ "request";
db.execute(operation + " from " + table);`,
		],
		[
			"unrelated interspersed literals",
			`const operation = "upd";
const unrelated = "calendar notification wellness";
const table = "approval_";
const other = "select employee from organization";
db.execute(operation + "ate " + table + "workflow set version = 2");`,
		],
		[
			"dynamic values beside constant protected SQL",
			`db.execute(dynamicStatement);
const operation = "del" + "ete";
const table = "approval_" + "request";
db.execute(operation + " from " + table);`,
		],
	] as const)(
		"keeps literal-fragment composability scanner-equivalent for %s",
		async (_name, body) => {
			const source = `import { db } from "@/db";\n${body}`;
			await withApprovalWriteTree(
				{ "scripts/literal-fragments.ts": source },
				async (workspaceRoot) => {
					const path = "scripts/literal-fragments.ts";
					const expected = (await analyzeApprovalWriteMutations(
						source,
						join(workspaceRoot, path),
					)).map(({ fileName: _fileName, ...mutation }) => ({
						...mutation,
						kind: "mutation" as const,
						path,
					}));
					expect(expected.length).toBeGreaterThan(0);
					expect(
						await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
					).toEqual(expected);
				},
			);
		},
	);

	it.each([
		[
			"dynamic-only SQL",
			`import { db } from "@/db";
db.execute(dynamicStatement);`,
		],
		[
			"constant non-mutation SQL",
			`import { sql } from "drizzle-orm";
sql\`select employee_id from organization\`;`,
		],
	] as const)(
		"excludes a trusted raw surface with no composable protected mutation: %s",
		async (_name, source) => {
			await withApprovalWriteTree(
				{ "scripts/non-mutation.ts": source },
				async (workspaceRoot) => {
					const withNativeProgram = vi.spyOn(
						nativeSourceAnalysis,
						"withNativeProgram",
					);
					try {
						expect(
							await analyzeApprovalWriteMutations(source, "scripts/non-mutation.ts"),
						).toEqual([]);
						expect(
							await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
						).toEqual([]);
						expect(withNativeProgram).not.toHaveBeenCalled();
					} finally {
						withNativeProgram.mockRestore();
					}
				},
			);
		},
	);

	it.each([
		[
			"a database namespace destructuring alias",
			"scripts/split-provenance.ts",
			`import * as database from "@/db";
const { db: client } = database;
const operation = "upd" + "ate";
const target = "appro" + "val_workflow";
const statement = operation + " " + target + " set version = 2";
client.execute(statement);`,
		],
		[
			"an imported database type alias",
			"scripts/split-provenance.ts",
			`import type { ApprovalDatabase as Db } from "@/lib/approvals/server/types";
declare const client: Db;
const operation = "del" + "ete";
const target = "appro" + "val_request";
const statement = operation + " from " + target;
client.execute(statement);`,
		],
		[
			"a Drizzle namespace destructuring alias",
			"scripts/split-provenance.ts",
			`import * as drizzle from "drizzle-orm";
const { sql: query } = drizzle;
const operation = "del" + "ete";
const target = "appro" + "val_request";
query\`\${operation} from \${target}\`;`,
		],
		[
			"a workflow-port transaction type alias",
			"scripts/split-provenance.ts",
			`import type { ApprovalTransactionClient as Client } from "@/lib/approvals/workflow/ports";
declare const client: Client;
const operation = "del" + "ete";
const target = "appro" + "val_request";
client.execute(operation + " from " + target);`,
		],
		[
			"an Effect database service",
			"scripts/split-provenance.ts",
			`import { Effect } from "effect";
import { DatabaseService } from "@/lib/effect/services/database.service";
const operation = "del" + "ete";
const target = "appro" + "val_request";
Effect.gen(function* () {
	const service = yield* DatabaseService;
	service.db.execute(operation + " from " + target);
});`,
		],
		[
			"an aliased pg client constructor",
			"scripts/split-provenance.ts",
			`import { Client as PgClient } from "pg";
const client = new PgClient();
const operation = "del" + "ete";
const target = "appro" + "val_request";
client.query(operation + " from " + target);`,
		],
		[
			"a Drizzle node-postgres namespace factory",
			"scripts/split-provenance.ts",
			`import * as nodePg from "drizzle-orm/node-postgres";
const client = nodePg.drizzle(driver);
const operation = "del" + "ete";
const target = "appro" + "val_request";
client.execute(operation + " from " + target);`,
		],
		[
			"a CommonJS database namespace",
			"apps/webapp/scripts/split-provenance.cjs",
			`const database = require("../src/db");
const operation = "del" + "ete";
const target = "appro" + "val_request";
database.db.execute(operation + " from " + target);`,
		],
		[
			"a dynamic database namespace",
			"apps/webapp/scripts/split-provenance.mjs",
			`const database = await import("../src/db");
const operation = "del" + "ete";
const target = "appro" + "val_request";
database.db.execute(operation + " from " + target);`,
		],
		[
			"a relative database import alias",
			"apps/webapp/scripts/split-provenance.ts",
			`import { db as client } from "../src/db";
const operation = "del" + "ete";
const target = "appro" + "val_request";
client.execute(operation + " from " + target);`,
		],
		[
			"a relative trusted type-module alias",
			"apps/webapp/scripts/split-provenance.ts",
			`import type { ApprovalDatabase as Db } from "../src/lib/approvals/server/types";
declare const client: Db;
const operation = "del" + "ete";
const target = "appro" + "val_request";
client.execute(operation + " from " + target);`,
		],
		[
			"a relative Effect database service",
			"apps/webapp/scripts/split-provenance.ts",
			`import { Effect } from "effect";
import { DatabaseService as DbTag } from "../src/lib/effect/services/database.service";
const operation = "del" + "ete";
const target = "appro" + "val_request";
Effect.gen(function* () {
	const service = yield* DbTag;
	service.db.execute(operation + " from " + target);
});`,
		],
	] as const)(
		"matches independent split SQL analysis through %s",
		async (_name, path, source) => {
			await withApprovalWriteTree({ [path]: source }, async (workspaceRoot) => {
				const expected = (await analyzeApprovalWriteMutations(
					source,
					join(workspaceRoot, path),
				)).map(({ fileName: _fileName, ...mutation }) => ({
					...mutation,
					kind: "mutation" as const,
					path,
				}));

				expect(expected).toHaveLength(1);
				expect(
					await scanApprovalWriteInventory({
						roots: [dirname(path)],
						workspaceRoot,
					}),
				).toEqual(expected);
			});
		},
	);

	it.each([
		[
			"trusted-name lookalikes",
			`interface ApprovalDatabase {}
const DatabaseService = formatter;
const operation = "del" + "ete";
const target = "appro" + "val_request";
execute(operation + " from " + target);`,
			false,
		],
		[
			"a Drizzle non-SQL import",
			`import { eq } from "drizzle-orm";
const operation = "del" + "ete";
const target = "appro" + "val_request";
query(operation + " from " + target);`,
			true,
		],
		[
			"a schema-only import",
			`import { employee } from "@/db/schema";
const operation = "del" + "ete";
const target = "appro" + "val_request";
execute(operation + " from " + target);`,
			true,
		],
		[
			"protected table text without provenance or a mutation surface",
			`const table = "approval_workflow";
const description = table + " rows";`,
			false,
		],
		[
			"a database-service label query",
			`import { DatabaseService } from "@/lib/effect/services/database.service";
const operation = "del" + "ete";
const target = "appro" + "val_request";
dbService.query(operation + " from " + target, loadRows);`,
			true,
		],
		[
			"an unrelated query beside a Drizzle SQL import",
			`import { sql } from "drizzle-orm";
const operation = "del" + "ete";
const target = "appro" + "val_request";
client.query(operation + " from " + target);`,
			true,
		],
	] as const)(
		"keeps semantic findings exact for %s",
		async (_name, source, admitted) => {
			await withApprovalWriteTree(
				{ "scripts/untrusted-raw-surface.ts": source },
				async (workspaceRoot) => {
					const withNativeProgram = vi.spyOn(
						nativeSourceAnalysis,
						"withNativeProgram",
					);
					try {
						expect(
							await scanApprovalWriteInventory({ roots: ["scripts"], workspaceRoot }),
						).toEqual([]);
						expect(withNativeProgram).toHaveBeenCalledTimes(admitted ? 1 : 0);
					} finally {
						withNativeProgram.mockRestore();
					}
				},
			);
		},
	);

	it.each(["js", "mjs", "cjs", "ts", "mts", "cts"] as const)(
		"scans an unowned executable .%s production script",
		async (extension) => {
			await withApprovalWriteTree(
				{ [`scripts/unowned.${extension}`]: WORKFLOW_INSERT },
				async (workspaceRoot) => {
					expect(
						await scanApprovalWriteBoundary({ roots: ["scripts"], workspaceRoot }),
					).toEqual([
						expect.objectContaining({
							kind: "mutation",
							operation: "insert",
							path: `scripts/unowned.${extension}`,
							table: "approval_workflow",
						}),
					]);
				},
			);
		},
	);

	it("allows only an exact normalized path, table, and operation entry", async () => {
		await withApprovalWriteTree(
			{
				"src/lib/approvals/workflow/repository.ts": WORKFLOW_INSERT,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({
						roots: ["src/../src"],
						workspaceRoot,
					}),
				).toEqual([]);
			},
		);
	});

	it("rejects a permitted table in the wrong file", async () => {
		await withApprovalWriteTree(
			{ "src/lib/approvals/workflow/other.ts": WORKFLOW_INSERT },
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					{
						column: 1,
						kind: "mutation",
						line: 2,
						operation: "insert",
						path: "src/lib/approvals/workflow/other.ts",
						table: "approval_workflow",
					},
				]);
			},
		);
	});

	it("rejects an extra operation in a permitted file", async () => {
		await withApprovalWriteTree(
			{
				"src/lib/approvals/outbox/writer.ts": `import { approvalOutbox, db } from "@/db";
db.delete(approvalOutbox);`,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					{
						column: 1,
						kind: "mutation",
						line: 2,
						operation: "delete",
						path: "src/lib/approvals/outbox/writer.ts",
						table: "approval_outbox",
					},
				]);
			},
		);
	});

	it("excludes exact test, spec, migration, generated, and symlink categories", async () => {
		await withApprovalWriteTree(
			{
				"workspace/drizzle/0055_guard_fixture.ts": WORKFLOW_INSERT,
				"workspace/scripts/__tests__/guard-fixture.ts": WORKFLOW_INSERT,
				"workspace/scripts/__specs__/guard-fixture.ts": WORKFLOW_INSERT,
				"workspace/scripts/guard-fixture.spec.ts": WORKFLOW_INSERT,
				"workspace/scripts/guard-fixture.test.ts": WORKFLOW_INSERT,
				"workspace/scripts/guard-fixture.spec.mjs": WORKFLOW_INSERT,
				"workspace/scripts/guard-fixture.test.js": WORKFLOW_INSERT,
				"workspace/src/db/auth-schema.ts": WORKFLOW_INSERT,
				"workspace/src/db/migrations/guard-fixture.ts": WORKFLOW_INSERT,
				"workspace/src/production-tests/guard-fixture.ts": WORKFLOW_INSERT,
				"outside/unowned.ts": WORKFLOW_INSERT,
			},
			async (containerRoot) => {
				const workspaceRoot = join(containerRoot, "workspace");
				symlinkSync(
					join(containerRoot, "outside"),
					join(workspaceRoot, "src/symlinked-production"),
					process.platform === "win32" ? "junction" : "dir",
				);
				const directoryLink = join(workspaceRoot, "src/symlinked-production");
				expect(lstatSync(directoryLink).isSymbolicLink()).toBe(true);
				const fileLink = join(workspaceRoot, "scripts/symlinked-fixture.ts");
				const realLstat = filesystem.lstatSync;
				let fileLinkIntercepted = 0;
				const fileLinkStat =
					process.platform === "win32"
						? vi
								.spyOn(filesystem, "lstatSync")
								.mockImplementation((...args) => {
									const stat = realLstat(...args);
									if (args[0] === fileLink) {
										fileLinkIntercepted++;
										return new Proxy(stat, {
											get(target, key) {
												return key === "isSymbolicLink"
													? () => true
													: Reflect.get(target, key);
											},
										});
									}
									return stat;
								})
						: undefined;
				try {
					if (process.platform === "win32") {
						writeFileSync(fileLink, WORKFLOW_INSERT);
					} else {
						symlinkSync(
							join(containerRoot, "outside/unowned.ts"),
							fileLink,
							"file",
						);
						expect(lstatSync(fileLink).isSymbolicLink()).toBe(true);
					}

					const findings = await scanApprovalWriteBoundary({
						roots: ["src", "scripts", "drizzle"],
						workspaceRoot,
					});
					expect(findings).toEqual([
						expect.objectContaining({
							kind: "mutation",
							path: "src/production-tests/guard-fixture.ts",
						}),
					]);
					if (process.platform === "win32") expect(fileLinkIntercepted).toBe(1);
					expect(
						readFileSync(join(containerRoot, "outside/unowned.ts"), "utf8"),
					).toBe(WORKFLOW_INSERT);
				} finally {
					fileLinkStat?.mockRestore();
				}
				if (process.platform === "win32")
					expect(lstatSync(fileLink).isSymbolicLink()).toBe(false);
				expect(filesystem.lstatSync).toBe(realLstat);
				if (process.platform === "win32") {
					expect(
						(await scanApprovalWriteBoundary({
							roots: ["src", "scripts", "drizzle"],
							workspaceRoot,
						})).map(({ path }) => path),
					).toEqual([
						"scripts/symlinked-fixture.ts",
						"src/production-tests/guard-fixture.ts",
					]);
				}
			},
		);
	});

	it("does not inherit permission from a similar directory prefix", async () => {
		await withApprovalWriteTree(
			{
				"src/lib/approvals/workflow/repository.ts/fixture.ts": WORKFLOW_INSERT,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						kind: "mutation",
						path: "src/lib/approvals/workflow/repository.ts/fixture.ts",
					}),
				]);
			},
		);
	});

	it("reports normalized path, table, operation, line, and column", async () => {
		await withApprovalWriteTree(
			{ "scripts/unowned.ts": `\n\n${WORKFLOW_INSERT}` },
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["scripts"], workspaceRoot }),
				).toEqual([
					{
						column: 1,
						kind: "mutation",
						line: 4,
						operation: "insert",
						path: "scripts/unowned.ts",
						table: "approval_workflow",
					},
				]);
			},
		);
	});

	it.each([
		["parse", 'import { approvalRequest, db } from "@/db"; db.delete('],
		[
			"analysis limit",
			[
				'import { approvalRequest, db } from "@/db";',
				"let table = unrelatedTable;",
				...Array.from(
					{ length: 257 },
					(_, index) => `if (condition${index}) table = approvalRequest;`,
				),
				"db.delete(table);",
			].join("\n"),
		],
	] as const)("fails closed on an analyzer %s failure", async (_name, source) => {
		await withApprovalWriteTree({ "src/broken.ts": source }, async (workspaceRoot) => {
			const findings = await scanApprovalWriteBoundary({
				roots: ["src"],
				workspaceRoot,
			});
			expect(findings).toHaveLength(1);
			expect(findings[0]).toMatchObject({
				kind: "error",
				path: "src/broken.ts",
			});
			expect(findings[0]).toHaveProperty("detail", expect.any(String));
		});
	});

	it.each([
		[
			"schema symbol",
			'import { approvalWorkflow } from "@/db";\nconst broken = (',
		],
		["table name", 'const table = "approval_workflow";\nconst broken = ('],
	] as const)(
		"does not prefilter a malformed plausible protected write by %s",
		async (_name, source) => {
			await withApprovalWriteTree({ "src/plausible.ts": source }, async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						kind: "error",
						path: "src/plausible.ts",
					}),
				]);
			});
		},
	);

	it("fails closed when a production source cannot be read", async () => {
		await withApprovalWriteTree(
			{ "src/unreadable.ts": WORKFLOW_INSERT },
			async (workspaceRoot) => {
				const fileName = join(workspaceRoot, "src/unreadable.ts");
				const realOpen = filesystem.openSync;
				let intercepted = 0;
				const open = vi
					.spyOn(filesystem, "openSync")
					.mockImplementation((...args) => {
						if (args[0] === fileName) {
							intercepted++;
							throw Object.assign(new Error("forced read denial"), {
								code: "EACCES",
							});
						}
						return realOpen(...args);
					});
				try {
					expect(
						await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
					).toEqual([
						{
							column: 0,
							detail: "Approval write boundary source read failed: EACCES.",
							error: "read",
							kind: "error",
							line: 0,
							path: "src/unreadable.ts",
						},
					]);
					expect(intercepted).toBe(1);
				} finally {
					open.mockRestore();
				}
				expect(filesystem.openSync).toBe(realOpen);
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					{
						column: 1,
						kind: "mutation",
						line: 2,
						operation: "insert",
						path: "src/unreadable.ts",
						table: "approval_workflow",
					},
				]);
				expect(readFileSync(fileName, "utf8")).toBe(WORKFLOW_INSERT);
			},
		);
	});

	it("fails closed on invalid and escaping roots", async () => {
		await withApprovalWriteTree({}, async (workspaceRoot) => {
			expect(
				await scanApprovalWriteBoundary({
					roots: ["missing", "../outside"],
					workspaceRoot,
				}),
			).toEqual([
				expect.objectContaining({ kind: "error", path: "../outside" }),
				expect.objectContaining({ kind: "error", path: "missing" }),
			]);
		});
	});

	it("exports the complete exact canonical owner map", () => {
		expect(CANONICAL_WRITE_OWNERS).toEqual({
			"src/lib/approvals/maintenance.ts": {
				approval_chain_instance: ["delete"],
				approval_decision_evidence: ["delete"],
				approval_delivery_intent: ["delete"],
				approval_delivery_message: ["delete"],
				approval_delivery_work: ["delete"],
				approval_invocation: ["delete"],
				approval_request: ["delete"],
				approval_review_binding: ["delete"],
				approval_submitted_revision: ["delete"],
				approval_workflow: ["delete"],
			},
			"src/lib/approvals/delivery/store.ts": {
				approval_delivery_intent: ["update"],
				approval_delivery_message: ["insert", "update"],
				approval_delivery_work: ["insert", "update"],
				approval_outbox: ["update"],
			},
			"src/lib/approvals/delivery/intents.ts": {
				approval_delivery_intent: ["insert"],
			},
			"src/lib/approvals/authority/gate.ts": {
				approval_workflow_rollout: ["insert"],
			},
			"src/lib/approvals/evidence/invocation.ts": {
				approval_invocation: ["insert"],
			},
			"src/lib/approvals/evidence/store.ts": {
				approval_decision_evidence: ["insert"],
				approval_review_binding: ["insert"],
				approval_submitted_revision: ["insert"],
			},
			"scripts/approval-workflow-rollout.ts": {
				approval_workflow_rollout: ["insert", "update"],
			},
			"src/lib/approvals/outbox/writer.ts": {
				approval_outbox: ["insert"],
			},
			"src/lib/approvals/projection/writer.ts": {
				approval_inbox_projection: ["insert", "update", "delete"],
				approval_requester_projection: ["insert", "update"],
			},
			"src/lib/approvals/workflow/compatibility-writer.ts": {
				approval_chain_instance: ["insert", "update"],
				approval_chain_stage_instance: ["insert", "update"],
				approval_request: ["insert", "update", "delete"],
				approval_workflow_stage: ["update"],
			},
			"src/lib/approvals/workflow/organization-rollout.ts": {
				approval_workflow_rollout: ["insert"],
			},
			"src/lib/approvals/workflow/repository.ts": {
				approval_stage_assignment: ["insert", "update"],
				approval_workflow: ["insert", "update"],
				approval_workflow_command: ["insert", "update"],
				approval_workflow_event: ["insert"],
				approval_workflow_stage: ["insert", "update"],
			},
		});
	});

	it("exports the complete exact temporary legacy exception map", () => {
		expect(TEMPORARY_LEGACY_WRITE_EXCEPTIONS).toEqual({
			"src/app/[locale]/(app)/absences/cancel-absence-core.ts": {
				approval_chain_instance: ["update"],
				approval_chain_stage_instance: ["update"],
				approval_request: ["delete"],
			},
			"src/lib/absences/sick-vacation-override.ts": {
				approval_request: ["insert", "update"],
			},
			"src/lib/approvals/escalation/legacy-transfer.ts": {
				approval_request: ["update"],
			},
			"src/lib/approvals/policies/chain-service.ts": {
				approval_chain_instance: ["insert", "update"],
				approval_chain_stage_instance: ["insert", "update"],
				approval_request: ["insert"],
			},
			"src/lib/approvals/server/absence-approvals.ts": {
				approval_request: ["insert"],
			},
			"src/lib/approvals/server/shared.ts": {
				approval_request: ["update"],
			},
			"src/lib/approvals/server/travel-expense-report-withdrawal.ts": {
				approval_chain_instance: ["update"],
				approval_chain_stage_instance: ["update"],
				approval_request: ["update"],
			},
			"src/lib/demo/demo-data.service.ts": {
				approval_request: ["insert"],
			},
			"src/lib/teams/jobs/escalation-checker.ts": {
				approval_request: ["update"],
			},
			"src/lib/time-record/migration/backfill.ts": {
				approval_request: ["update"],
			},
			"src/lib/time-tracking/work-records/repair.ts": {
				approval_request: ["update"],
			},
		});
	});

	it("registers source writes only for work records and the named writers", () => {
		// Outside work records only these functions write the work tables (Time Tracking
		// ADR 0010): live work, pending corrections, approval references and absence records.
		const named = [
			approvalWriteBoundary.LIVE_WORK_WRITERS,
			approvalWriteBoundary.PENDING_CORRECTION_WRITERS,
			approvalWriteBoundary.APPROVAL_REFERENCE_WRITERS,
			approvalWriteBoundary.ABSENCE_RECORD_WRITERS,
		].flatMap((writers) =>
			Object.entries(writers).flatMap(([path, functions]) =>
				functions.map((functionName) => `${path}#${functionName}`),
			),
		);
		const registered = [
			...Object.entries(CANONICAL_SOURCE_WRITE_OWNERS),
			...Object.entries(SOURCE_WRITE_EXCEPTIONS),
		].flatMap(([path, capabilities]) =>
			capabilities.map((capability) => `${path}#${capability.functionName}`),
		);
		const outsideWorkRecords = registered.filter(
			(writer) => !writer.startsWith(approvalWriteBoundary.WORK_RECORDS_MODULE),
		);

		// Every registered writer outside work records is named, and every name is registered.
		expect([...new Set(outsideWorkRecords)].sort()).toEqual([...new Set(named)].sort());
		const workRecordsWriters = [...new Set(registered)].filter((writer) =>
			writer.startsWith(approvalWriteBoundary.WORK_RECORDS_MODULE),
		);
		expect(workRecordsWriters.sort()).toEqual([
			"src/lib/time-tracking/work-records/amend.ts#adoptRecordedEntry",
			"src/lib/time-tracking/work-records/amend.ts#writeAmendedPair",
			"src/lib/time-tracking/work-records/create-new.ts#insertNewWorkPeriod",
			"src/lib/time-tracking/work-records/create.ts#closeLiveWorkPeriod",
			"src/lib/time-tracking/work-records/create.ts#insertCanonicalRecord",
			"src/lib/time-tracking/work-records/delete.ts#deleteWorkRecord",
			"src/lib/time-tracking/work-records/divide.ts#writeGeneratedHalf",
			"src/lib/time-tracking/work-records/divide.ts#writeRetainedHalf",
			"src/lib/time-tracking/work-records/entry-writer.ts#insertAppendedEntry",
			"src/lib/time-tracking/work-records/entry-writer.ts#supersedeEndpoint",
			"src/lib/time-tracking/work-records/erase-history.ts#eraseEmployeeWorkHistory",
			"src/lib/time-tracking/work-records/open-record.ts#correctOpenWorkRecord",
			"src/lib/time-tracking/work-records/pair-writer.ts#insertAllocations",
			"src/lib/time-tracking/work-records/pair-writer.ts#replaceProjectAllocation",
			"src/lib/time-tracking/work-records/pair-writer.ts#writeCanonicalDetail",
			"src/lib/time-tracking/work-records/project-missing-tasks.ts#clearProjectMissingTasks",
			"src/lib/time-tracking/work-records/prune-orphaned-records.ts#pruneOrphanedWorkRecord",
			"src/lib/time-tracking/work-records/repair.ts#attachWorkRecord",
			"src/lib/time-tracking/work-records/repair.ts#insertDetail",
			"src/lib/time-tracking/work-records/repair.ts#repairWorkRecord",
			"src/lib/time-tracking/work-records/repair.ts#writeRepairedPeriod",
			"src/lib/time-tracking/work-records/revision.ts#advanceWorkRevision",
		].sort());
	});

	it("allows a source write only for its exact declared function capability", async () => {
		await withApprovalWriteTree(
			{
				"src/lib/approvals/server/time-correction-approvals.ts":
					'import { db, workPeriod } from "@/db";\nexport function bindTimeCorrectionWorkflowToWorkPeriod() { return db.update(workPeriod).set({ approvalWorkflowId: "workflow-1" }); }\nexport function hiddenBinding() { return db.update(workPeriod).set({ approvalWorkflowId: "workflow-2" }); }',
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						columns: ["approval_workflow_id"],
						functionName: "hiddenBinding",
						kind: "mutation",
						table: "work_period",
					}),
				]);
			},
		);
	});

	it.each([
		["renamed owner", "finalizeOrdinaryWorkPeriodTerminalWrong"],
		["endpoint owner", "POST"],
	] as const)(
		"rejects an ordinary finalization from a %s",
		async (_label, functionName) => {
			const path =
				functionName === "POST"
					? "src/app/api/approvals/finalize/route.ts"
					: "src/lib/approvals/server/work-period-approvals.ts";
			await withApprovalWriteTree(
				{
					[path]: `import { db, workPeriod } from "@/db";
export function ${functionName}() {
  return db.update(workPeriod).set({ approvalStatus: "approved", pendingChanges: null });
}`,
				},
				async (workspaceRoot) => {
					expect(
						await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
					).toEqual([
						expect.objectContaining({
							functionName,
							path,
							table: "work_period",
						}),
					]);
				},
			);
		},
	);

	it("rejects a dynamic payload and a new bypass file while allowing the exact finalizer", async () => {
		const ownerPath = "src/lib/approvals/server/work-period-approvals.ts";
		await withApprovalWriteTree(
			{
				[ownerPath]: `import { db, workPeriod } from "@/db";
export function bindPreCanonicalOrdinaryWorkflow() {
  return db.update(workPeriod).set({ approvalWorkflowId: "workflow" });
}
export function dynamicFinalizer(patch: object) {
  return db.update(workPeriod).set(patch);
}`,
				"src/lib/approvals/server/work-period-finalization-bypass.ts":
					'import { db, workPeriod } from "@/db"; export function bypass() { return db.update(workPeriod).set({ approvalWorkflowId: "workflow" }); }',
			},
			async (workspaceRoot) => {
				const findings = await scanApprovalWriteBoundary({
					roots: ["src"],
					workspaceRoot,
				});
				expect(findings).toEqual([
					expect.objectContaining({
						functionName: "dynamicFinalizer",
						path: ownerPath,
						uncertainty: "dynamic_payload",
					}),
					expect.objectContaining({
						functionName: "bypass",
						path: "src/lib/approvals/server/work-period-finalization-bypass.ts",
					}),
				]);
			},
		);
	});

	it("allows no ordinary finalizer and no terminal-split Drizzle owner of canonical records", async () => {
		// The ordinary finalizer decides through work records (#1227); its file owns no canonical write.
		const finalizerPath = "src/lib/approvals/server/work-period-approvals.ts";
		// The terminal break divides through work records (#1221); its file owns no write.
		const splitPath =
			"src/lib/time-tracking/policy-clock-out-terminal-break.ts";
		await withApprovalWriteTree(
			{
				[finalizerPath]: `import { db, timeRecord } from "@/db";
export function finalizeOrdinaryWorkPeriodTerminal() {
  return db.update(timeRecord).set({ approvalState: "approved" });
}
export function renamedFinalizer() {
  return db.update(timeRecord).set({ approvalState: "approved" });
}`,
				[splitPath]: `import { db, timeRecord } from "@/db";
export function applyPolicyClockOutTerminalBreakInTransaction() {
  return db.insert(timeRecord).values({ organizationId, employeeId, startAt, endAt, durationMinutes, approvalState: "approved" });
}`,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						functionName: "finalizeOrdinaryWorkPeriodTerminal",
						path: finalizerPath,
						table: "time_record",
					}),
					expect.objectContaining({
						functionName: "renamedFinalizer",
						path: finalizerPath,
						table: "time_record",
					}),
					expect.objectContaining({
						functionName: "applyPolicyClockOutTerminalBreakInTransaction",
						path: splitPath,
						table: "time_record",
					}),
				]);
			},
		);
	});

	it("allows only exact injected creation and correction owners", async () => {
		const canonicalPath = "src/lib/time-tracking/work-records/create.ts";
		const correctionPath = "src/lib/time-tracking/work-records/amend.ts";
		const recordPath = "src/lib/effect/services/time-record.service.ts";
		await withApprovalWriteTree(
			{
				[canonicalPath]: `import { db, timeRecord } from "@/db";
export function insertCanonicalRecord() {
  return db.insert(timeRecord).values({ organizationId, employeeId, recordKind: "work", startAt, endAt, durationMinutes, approvalState: "approved", origin, createdBy, updatedBy });
}
export function wrongCompletedPeriodOwner() {
  return db.insert(timeRecord).values({ organizationId, employeeId, recordKind: "work", startAt, endAt, durationMinutes, approvalState: "approved", origin, createdBy, updatedBy });
}`,
				[correctionPath]: `import { db, workPeriod } from "@/db";
export function writeAmendedPair() {
  return db.update(workPeriod).set({
    clockInId, clockOutId, startTime, endTime, durationMinutes, approvalStatus, pendingChanges,
    projectId, taskId, isBillable, missingTask, workCategoryId, workLocationType,
    vehicleKind, vehicleId, odometerStartKm, odometerEndKm, drivenDistanceKm, graphRevision,
  });
}
export function dynamicCorrectionOwner(patch: object) {
  return db.update(workPeriod).set(patch);
}`,
				[recordPath]: `import { db, timeRecord } from "@/db";
export function createTimeRecord() {
  return db.insert(timeRecord).values({ organizationId, employeeId, startAt, endAt, durationMinutes, approvalState: "approved" });
}
export function renamedCreateTimeRecord() {
  return db.insert(timeRecord).values({ organizationId, employeeId, startAt, endAt, durationMinutes, approvalState: "approved" });
}`,
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					// The generic canonical creation owner was retired (#327, W18).
					expect.objectContaining({
						functionName: "createTimeRecord",
						path: recordPath,
					}),
					expect.objectContaining({
						functionName: "renamedCreateTimeRecord",
						path: recordPath,
					}),
					expect.objectContaining({
						functionName: "dynamicCorrectionOwner",
						path: correctionPath,
						uncertainty: "dynamic_payload",
					}),
					expect.objectContaining({
						functionName: "wrongCompletedPeriodOwner",
						path: canonicalPath,
					}),
				]);
			},
		);
	});

	it("does not let a concrete canonical owner absorb an unresolved source write", async () => {
		await withApprovalWriteTree(
			{
				"src/lib/approvals/server/time-correction-approvals.ts":
					'import { db, workPeriod } from "@/db";\nexport function bindTimeCorrectionWorkflowToWorkPeriod(patch: object) { return db.update(workPeriod).set({ approvalWorkflowId: "workflow-1", ...patch }); }',
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						columns: ["approval_workflow_id"],
						functionName: "bindTimeCorrectionWorkflowToWorkPeriod",
						kind: "mutation",
						table: "work_period",
						uncertainty: "dynamic_payload",
					}),
				]);
			},
		);
	});

	it("allows only an exact uncertainty-bearing source exception", async () => {
		const path = "src/lib/time-record/migration/backfill.ts";
		const capabilities = SOURCE_WRITE_EXCEPTIONS[path] as unknown as Array<
			Record<string, unknown>
		>;
		const original = capabilities[0];
		const source =
			'import { db, timeRecord } from "@/db";\nexport function upsertCanonicalAbsenceRecords(rows: object[]) { return db.insert(timeRecord).values(rows); }';
		await withApprovalWriteTree({ [path]: source }, async (workspaceRoot) => {
			const scan = async () =>
				await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot });
			try {
				expect(await scan()).toEqual([]);

				capabilities[0] = { ...original, uncertainty: "dynamic_sql" };
				expect(await scan()).toEqual([
					expect.objectContaining({ uncertainty: "dynamic_payload" }),
				]);

				const certain = { ...original };
				delete certain.uncertainty;
				capabilities[0] = certain;
				expect(await scan()).toEqual([
					expect.objectContaining({ uncertainty: "dynamic_payload" }),
				]);
			} finally {
				capabilities[0] = original ?? {};
			}
		});
	});

	it("keeps uncertainty exceptions scoped to their named helper", async () => {
		const path = "src/lib/time-record/migration/backfill.ts";
		const source = `import { db, timeRecord } from "@/db";
export async function upsertCanonicalAbsenceRecords(rows: object[]) {
  return db.transaction(async (tx) => tx.insert(timeRecord).values(rows));
}
export async function hiddenImport(rows: object[]) {
  return db.transaction(async (tx) => tx.insert(timeRecord).values(rows));
}`;

		await withApprovalWriteTree({ [path]: source }, async (workspaceRoot) => {
			expect(
				await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
			).toEqual([
				expect.objectContaining({
					functionName: "hiddenImport",
					path,
					table: "time_record",
					uncertainty: "dynamic_payload",
				}),
			]);
		});
	});

	it("retains only the complete analyzer-proven direct absence exceptions", async () => {
		const analyzeOperations = async (relativePath: string) => {
			const fileName = join(process.cwd(), relativePath);
			return (await analyzeApprovalWriteMutations(
				readFileSync(fileName, "utf8"),
				fileName,
			)).map(({ operation, table }) => ({ operation, table }));
		};

		expect(
			await analyzeOperations("src/lib/approvals/server/absence-approvals.ts"),
		).toEqual([
			{ operation: "update", table: "time_record" },
			{ operation: "insert", table: "approval_request" },
		]);
		expect(
			await analyzeOperations("src/app/[locale]/(app)/absences/cancel-absence-core.ts"),
		).toEqual([
			{ operation: "update", table: "approval_chain_stage_instance" },
			{ operation: "update", table: "approval_chain_instance" },
			{ operation: "delete", table: "approval_request" },
		]);
	});

	it("keeps ownerless canonical tables deny-all", async () => {
		await withApprovalWriteTree(
			{
				"src/unowned-delivery.ts":
					'import { approvalOutboxDelivery, db } from "@/db";\ndb.insert(approvalOutboxDelivery);',
				"src/unowned-migration-issue.ts":
					'import { approvalWorkflowMigrationIssue, db } from "@/db";\ndb.insert(approvalWorkflowMigrationIssue);',
			},
			async (workspaceRoot) => {
				expect(
					await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot }),
				).toEqual([
					expect.objectContaining({
						kind: "mutation",
						path: "src/unowned-delivery.ts",
						table: "approval_outbox_delivery",
					}),
					expect.objectContaining({
						kind: "mutation",
						path: "src/unowned-migration-issue.ts",
						table: "approval_workflow_migration_issue",
					}),
				]);
			},
		);
	});

	it("admits a write through every protected approval table symbol to analysis", async () => {
		const files = Object.fromEntries(
			PROTECTED_APPROVAL_TABLES.map((table, index) => {
				const symbol = table.replaceAll(/_([a-z])/g, (_match, letter: string) =>
					letter.toUpperCase(),
				);
				return [
					`src/write-${index}.ts`,
					`import { db } from "@/db";\nimport { ${symbol} } from "@/db/schema";\ndb.insert(${symbol});`,
				];
			}),
		);

		await withApprovalWriteTree(files, async (workspaceRoot) => {
			expect(
				(await scanApprovalWriteInventory({ roots: ["src"], workspaceRoot }))
					.map((finding) =>
						finding.kind === "mutation" ? finding.table : finding.detail,
					)
					.sort(),
			).toEqual([...PROTECTED_APPROVAL_TABLES].sort());
		});
	});

	it("matches the production inventory exactly to declared owners and exceptions, with no unowned writes", async () => {
		// Exact set equality catches both unowned writes and stale declarations.
		// Scan once: a second boundary-only scan repeats the same native analysis.
		const inventory = await scanApprovalWriteInventory({
			roots: ["src", "scripts"],
			workspaceRoot: process.cwd(),
		});
		const actual = new Set(
			inventory
				.filter((finding) => finding.kind === "mutation")
				.map((finding) =>
					finding.table === "time_entry" ||
					finding.table === "work_period" ||
					finding.table === "time_record" ||
					finding.table === "time_record_work" ||
					finding.table === "time_record_allocation"
						? `${finding.path}\0${finding.table}\0${finding.operation}\0${finding.functionName ?? ""}\0${finding.columns?.join(",") ?? ""}\0${finding.semantic ?? ""}\0${finding.uncertainty ?? ""}`
						: `${finding.path}\0${finding.table}\0${finding.operation}`,
				),
		);
		const declaredApproval = [
			...Object.entries(CANONICAL_WRITE_OWNERS),
			...Object.entries(TEMPORARY_LEGACY_WRITE_EXCEPTIONS),
		].flatMap(([path, tables]) =>
			Object.entries(tables).flatMap(([table, operations]) =>
				operations.map((operation) => `${path}\0${table}\0${operation}`),
			),
		);
		const declaredSource = [
			...Object.entries(CANONICAL_SOURCE_WRITE_OWNERS),
			...Object.entries(SOURCE_WRITE_EXCEPTIONS),
		].flatMap(([path, capabilities]) =>
			capabilities.map(
				(capability) =>
					`${path}\0${capability.table}\0${capability.operation}\0${"functionName" in capability ? capability.functionName : ""}\0${capability.columns.join(",")}\0${"semantic" in capability ? capability.semantic : ""}\0${"uncertainty" in capability ? capability.uncertainty : ""}`,
			),
		);

		expect(inventory.filter((finding) => finding.kind === "error")).toEqual([]);
		expect([...actual].sort()).toEqual(
			[...declaredApproval, ...declaredSource].sort(),
		);
	}, 300_000);

	it("detects every required injected production mutation site", async () => {
		const expected = [
			{
				path: "src/lib/time-tracking/work-records/create.ts",
				functionName: "insertCanonicalRecord",
				table: "time_record",
				operation: "insert",
			},
			{
				path: "src/lib/time-tracking/work-records/create.ts",
				functionName: "insertCanonicalRecord",
				table: "time_record_work",
				operation: "insert",
			},
			{
				path: "src/lib/time-tracking/work-records/pair-writer.ts",
				functionName: "insertAllocations",
				table: "time_record_allocation",
				operation: "insert",
			},
			{
				path: "src/lib/time-tracking/work-records/amend.ts",
				functionName: "writeAmendedPair",
				table: "work_period",
				operation: "update",
			},
			{
				path: "src/lib/time-tracking/work-records/amend.ts",
				functionName: "writeAmendedPair",
				table: "time_record",
				operation: "update",
			},
		] as const;
		const byPath = new Map<
			string,
			Awaited<ReturnType<typeof analyzeApprovalWriteMutations>>
		>();

		for (const site of expected) {
			let mutations = byPath.get(site.path);
			if (!mutations) {
				const fileName = join(process.cwd(), site.path);
				mutations = await analyzeApprovalWriteMutations(
					readFileSync(fileName, "utf8"),
					fileName,
				);
				byPath.set(site.path, mutations);
			}
			expect(mutations).toContainEqual(
				expect.objectContaining({
					functionName: site.functionName,
					operation: site.operation,
					table: site.table,
				}),
			);
		}
	});

	it("does not grant actions, handlers, inbox, bot, or routes ordinary owner capabilities", () => {
		const forbiddenOwners = [
			"src/app/[locale]/(app)/time-tracking/actions.ts",
			"src/app/[locale]/(app)/time-tracking/actions/approvals.ts",
			"src/app/[locale]/(app)/time-tracking/actions/corrections.ts",
			"src/app/api/approvals/route.ts",
			"src/app/api/time-entries/corrections/route.ts",
			"src/lib/approvals/handlers/time-correction.handler.ts",
			"src/lib/approvals/inbox/decision-service.ts",
			"src/lib/bot/commands/clock-out.ts",
			"src/lib/approvals/server/time-correction-cancellation.ts",
		];

		for (const path of forbiddenOwners) {
			expect(CANONICAL_WRITE_OWNERS).not.toHaveProperty(path);
			expect(TEMPORARY_LEGACY_WRITE_EXCEPTIONS).not.toHaveProperty(path);
			expect(CANONICAL_SOURCE_WRITE_OWNERS).not.toHaveProperty(path);
		}
		expect(
			TEMPORARY_LEGACY_WRITE_EXCEPTIONS["src/lib/demo/demo-data.service.ts"],
		).toEqual({
			approval_request: ["insert"],
		});
	});
});

/** Registers a fixture capability for one test; the registry is restored afterwards. */
async function withRegisteredSourceWrite(
	path: string,
	capability: Record<string, unknown>,
	run: () => void | Promise<void>,
): Promise<void> {
	const owners = CANONICAL_SOURCE_WRITE_OWNERS as unknown as Record<
		string,
		Array<Record<string, unknown>> | undefined
	>;
	const original = owners[path];
	owners[path] = [...(original ?? []), capability];
	try {
		await run();
	} finally {
		if (original) owners[path] = original;
		else delete owners[path];
	}
}

describe("work records seam (Time Tracking ADR 0010)", () => {
	it("reports updates and deletes of the canonical work tables and work periods", async () => {
		const source = `import { db, timeRecord, timeRecordAllocation, timeRecordWork, workPeriod } from "@/db";
import { eq } from "drizzle-orm";
export function amendDetail(id: string) {
  return db.update(timeRecordWork).set({ workCategoryId: "category" }).where(eq(timeRecordWork.recordId, id));
}
export function amendAllocation(id: string) {
  return db.update(timeRecordAllocation).set({ isBillable: true }).where(eq(timeRecordAllocation.recordId, id));
}
export function dropAllocations(id: string) {
  return db.delete(timeRecordAllocation).where(eq(timeRecordAllocation.recordId, id));
}
export function dropRecord(id: string) {
  return db.delete(timeRecord).where(eq(timeRecord.id, id));
}
export function dropPeriod(id: string) {
  return db.delete(workPeriod).where(eq(workPeriod.id, id));
}`;

		expect(
			(await analyzeApprovalWriteMutations(source, FILE_NAME)).map(
				({ columns, functionName, operation, table }) => ({
					columns,
					functionName,
					operation,
					table,
				}),
			),
		).toEqual([
			{
				columns: ["work_category_id"],
				functionName: "amendDetail",
				operation: "update",
				table: "time_record_work",
			},
			{
				columns: ["is_billable"],
				functionName: "amendAllocation",
				operation: "update",
				table: "time_record_allocation",
			},
			{
				columns: undefined,
				functionName: "dropAllocations",
				operation: "delete",
				table: "time_record_allocation",
			},
			{
				columns: undefined,
				functionName: "dropRecord",
				operation: "delete",
				table: "time_record",
			},
			{
				columns: undefined,
				functionName: "dropPeriod",
				operation: "delete",
				table: "work_period",
			},
		]);
	});

	it("reports every work column of a work period, not only its approval columns", async () => {
		const source = `import { db, workPeriod } from "@/db";
export function retag() {
  return db.update(workPeriod).set({ projectId: "project", graphRevision: 2, updatedAt: new Date() });
}`;

		expect(await analyzeApprovalWriteMutations(source, FILE_NAME)).toEqual([
			expect.objectContaining({
				columns: ["graph_revision", "project_id"],
				functionName: "retag",
				table: "work_period",
			}),
		]);
	});

	it("fails a writer of a canonical table outside work records, even once registered", async () => {
		const path = "src/lib/time-tracking/rogue-detail-writer.ts";
		const capability = {
			columns: ["work_category_id"],
			functionName: "rogueDetail",
			operation: "update",
			table: "time_record_work",
		};
		await withApprovalWriteTree(
			{
				[path]: `import { db, timeRecordWork } from "@/db";
import { eq } from "drizzle-orm";
export function rogueDetail(id: string) {
  return db.update(timeRecordWork).set({ workCategoryId: "category" }).where(eq(timeRecordWork.recordId, id));
}`,
			},
			async (workspaceRoot) => {
				const scan = async () => await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot });
				const failure = expect.objectContaining({
					functionName: "rogueDetail",
					path,
					table: "time_record_work",
					violation: expect.stringContaining("ADR 0010"),
				});
				expect(await scan()).toEqual([failure]);
				await withRegisteredSourceWrite(path, capability, async () => {
					expect(await scan()).toEqual([failure]);
				});
			},
		);
	});

	it("lets work records write the canonical tables once the write is registered", async () => {
		const path = "src/lib/time-tracking/work-records/fixture-writer.ts";
		await withApprovalWriteTree(
			{
				[path]: `import { db, timeRecordWork } from "@/db";
import { eq } from "drizzle-orm";
export function writeDetail(id: string) {
  return db.update(timeRecordWork).set({ workCategoryId: "category" }).where(eq(timeRecordWork.recordId, id));
}`,
			},
			async (workspaceRoot) => {
				const scan = async () => await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot });
				expect(await scan()).toEqual([
					expect.objectContaining({ functionName: "writeDetail", path }),
				]);
				expect((await scan())[0]).not.toHaveProperty("violation");
				await withRegisteredSourceWrite(
					path,
					{
						columns: ["work_category_id"],
						functionName: "writeDetail",
						operation: "update",
						table: "time_record_work",
					},
					async () => expect(await scan()).toEqual([]),
				);
			},
		);
	});

	it("fails a writer of work periods and time entries outside work records and live work", async () => {
		const path = "src/lib/approvals/server/rogue-work-writer.ts";
		await withApprovalWriteTree(
			{
				[path]: `import { db, timeEntry, workPeriod } from "@/db";
import { eq } from "drizzle-orm";
export function retagPeriod(id: string) {
  return db.update(workPeriod).set({ projectId: "project" }).where(eq(workPeriod.id, id));
}
export function appendEntry(values: { employeeId: string; organizationId: string; timestamp: Date }) {
  return db.insert(timeEntry).values({ employeeId: values.employeeId, organizationId: values.organizationId, type: "clock_in", timestamp: values.timestamp });
}`,
			},
			async (workspaceRoot) => {
				const capabilities = [
					{
						columns: ["project_id"],
						functionName: "retagPeriod",
						operation: "update",
						table: "work_period",
					},
					{
						columns: ["employee_id", "organization_id", "timestamp", "type"],
						functionName: "appendEntry",
						operation: "insert",
						table: "time_entry",
					},
				];
				const scan = async () => await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot });
				const failures = [
					expect.objectContaining({
						functionName: "retagPeriod",
						table: "work_period",
						violation: expect.stringContaining("ADR 0010"),
					}),
					expect.objectContaining({
						functionName: "appendEntry",
						table: "time_entry",
						violation: expect.stringContaining("ADR 0010"),
					}),
				];
				expect(await scan()).toEqual(expect.arrayContaining(failures));
				await withRegisteredSourceWrite(path, capabilities[0] ?? {}, async () =>
					await withRegisteredSourceWrite(path, capabilities[1] ?? {}, async () => {
						expect(await scan()).toEqual(expect.arrayContaining(failures));
						expect(await scan()).toHaveLength(2);
					}),
				);
			},
		);
	});

	it("fails a live-work function that ends a work period or writes one that has ended", async () => {
		const path = "src/lib/time-tracking/clocking/vehicle-use.ts";
		const live = `import { db, workPeriod } from "@/db";
import { and, eq, isNull } from "drizzle-orm";
export async function writeLive(id: string) {
  await db.update(workPeriod).set({ vehicleKind: null, vehicleId: null, odometerStartKm: null, odometerEndKm: null, drivenDistanceKm: null, updatedAt: new Date() }).where(and(eq(workPeriod.id, id), eq(workPeriod.isActive, true), isNull(workPeriod.endTime)));
}`;
		const ending = `import { db, workPeriod } from "@/db";
import { and, eq, isNull } from "drizzle-orm";
export async function writeLive(id: string, end: Date) {
  await db.update(workPeriod).set({ endTime: end, durationMinutes: 5 }).where(and(eq(workPeriod.id, id), isNull(workPeriod.endTime)));
}`;
		const unguarded = `import { db, workPeriod } from "@/db";
import { eq } from "drizzle-orm";
export async function writeLive(id: string) {
  await db.update(workPeriod).set({ vehicleKind: null, vehicleId: null, odometerStartKm: null, odometerEndKm: null, drivenDistanceKm: null, updatedAt: new Date() }).where(eq(workPeriod.id, id));
}`;
		await withApprovalWriteTree({ [path]: live }, async (workspaceRoot) => {
			expect(await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot })).toEqual([]);
		});
		for (const [source, columns, reason] of [
			[ending, ["duration_minutes", "end_time"], "ended"],
			[
				unguarded,
				[
					"driven_distance_km",
					"odometer_end_km",
					"odometer_start_km",
					"vehicle_id",
					"vehicle_kind",
				],
				"ended",
			],
		] as const) {
			await withApprovalWriteTree({ [path]: source }, async (workspaceRoot) => {
				const scan = async () => await scanApprovalWriteBoundary({ roots: ["src"], workspaceRoot });
				const failure = expect.objectContaining({
					functionName: "writeLive",
					table: "work_period",
					violation: expect.stringMatching(new RegExp(`ADR 0010.*${reason}`)),
				});
				expect(await scan()).toEqual([failure]);
				// Registering the write does not make it live work.
				await withRegisteredSourceWrite(
					path,
					{
						columns: [...columns],
						functionName: "writeLive",
						operation: "update",
						table: "work_period",
						...(source === ending ? { semantic: "live_work" } : {}),
					},
					async () => expect(await scan()).toEqual([failure]),
				);
			});
		}
	});

	// spec-3 L2: an absence writer is allowed by what it writes, not by its name alone.
	it("allows a named absence writer only an absence record's base columns", () => {
		const path = "src/lib/absences/sick-vacation-override.ts";
		const update = (columns: string[]) =>
			workRecordsSeamViolation(path, {
				columns,
				functionName: "rejectCanonicalAbsenceInTransaction",
				operation: "update",
				table: "time_record",
			});

		expect(update(["approval_state"])).toBeNull();
		expect(update(["duration_minutes", "end_at", "start_at"])).toBeNull();
		expect(update(["approval_state", "updated_by"])).toMatch(/ADR 0010.*absence record/);
		expect(
			workRecordsSeamViolation(path, {
				functionName: "rejectCanonicalAbsenceInTransaction",
				operation: "update",
				table: "time_record",
				uncertainty: "dynamic_payload",
			}),
		).toMatch(/ADR 0010.*absence record/);
		expect(
			workRecordsSeamViolation(path, {
				columns: ["employee_id", "organization_id", "start_at"],
				functionName: "createCanonicalAbsenceInTransaction",
				operation: "insert",
				table: "time_record",
			}),
		).toMatch(/ADR 0010.*record_kind/);
	});

	it("registers only writes the seam allows", () => {
		const declared = [
			...Object.entries(CANONICAL_SOURCE_WRITE_OWNERS),
			...Object.entries(SOURCE_WRITE_EXCEPTIONS),
		].flatMap(([path, capabilities]) =>
			capabilities.map((capability) => ({
				path,
				capability,
				violation: workRecordsSeamViolation(path, capability),
			})),
		);

		expect(declared.filter(({ violation }) => violation !== null)).toEqual([]);
	});
});
