import { describe, expect, it } from "vitest";
import { analyzeApprovalWorkflowEventMutations } from "./event-append-only-typescript";

const FILE_NAME = "/repo/apps/webapp/src/lib/fixture.ts";
const WORKFLOW_FILE_NAME =
	"/repo/apps/webapp/src/lib/approvals/workflow/fixture.ts";

describe("analyzeApprovalWorkflowEventMutations", () => {
	it("does not retain source or provenance when analyzing the same file again", async () => {
		const protectedSource = `import { approvalWorkflowEvent, db } from "@/db";
db.delete(approvalWorkflowEvent);`;
		const harmlessSource = `const approvalWorkflowEvent = localTable;
const db = formatter;
db.delete(approvalWorkflowEvent);`;

		expect(
			await analyzeApprovalWorkflowEventMutations(protectedSource, FILE_NAME),
		).toHaveLength(1);
		expect(
			await analyzeApprovalWorkflowEventMutations(harmlessSource, FILE_NAME),
		).toEqual([]);
	});

	it("rejects malformed source before returning a partial violation result", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
db.delete(approvalWorkflowEvent);
const unfinished = \`delete from approval_workflow_event`;
		let error: unknown;

		try {
			await analyzeApprovalWorkflowEventMutations(source, FILE_NAME);
		} catch (caught) {
			error = caught;
		}

		expect(error).toMatchObject({
			message:
				`Approval workflow event mutation analysis parse error at ${FILE_NAME}:3:56 ` +
				"[TS1160] Unterminated template literal.",
		});
	});

	it("resolves a relative schema import from a Windows-style source file name", async () => {
		const source = `import { approvalWorkflowEvent } from "../../../db/schema/approval-workflow";
import { db } from "../../../db";
db.delete(approvalWorkflowEvent);`;
		const fileName =
			"C:\\repo\\apps\\webapp\\src\\lib\\approvals\\workflow\\fixture.ts";

		expect(await analyzeApprovalWorkflowEventMutations(source, fileName)).toEqual([
			{
				column: 1,
				fileName,
				kind: "drizzle_delete",
				line: 3,
			},
		]);
	});

	it("canonicalizes Windows dot segments before resolving relative DB imports", async () => {
		const source = `import { approvalWorkflowEvent } from "../../../db/schema/approval-workflow";
import { db } from "../../../db";
db.delete(approvalWorkflowEvent);`;
		const fileName =
			"C:\\repo\\apps\\webapp\\src\\junk\\..\\lib\\approvals\\workflow\\fixture.ts";

		expect(await analyzeApprovalWorkflowEventMutations(source, fileName)).toEqual([
			{
				column: 1,
				fileName,
				kind: "drizzle_delete",
				line: 3,
			},
		]);
	});

	it("resolves a relative workflow ports receiver from a Windows-style source file name", async () => {
		const source = `import type { ApprovalTransactionClient as Transaction } from "./ports";
declare const transaction: Transaction;
transaction.execute("update approval_workflow_event set version = 2");`;
		const fileName =
			"C:\\repo\\apps\\webapp\\src\\lib\\approvals\\workflow\\fixture.ts";

		expect(await analyzeApprovalWorkflowEventMutations(source, fileName)).toEqual([
			{
				column: 1,
				fileName,
				kind: "raw_sql_update",
				line: 3,
			},
		]);
	});

	it.each([
		"(approvalWorkflowEvent)",
		"approvalWorkflowEvent as unknown",
		"<unknown>approvalWorkflowEvent",
		"approvalWorkflowEvent!",
		"approvalWorkflowEvent satisfies unknown",
	] as const)("unwraps a protected event table: %s", async (table) => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";

db.update(${table});`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_update",
				line: 3,
			},
		]);
	});

	it("resolves sql destructured from a Drizzle namespace", async () => {
		const source = `import * as drizzle from "drizzle-orm";
const { sql } = drizzle;
sql\`delete from approval_workflow_event\`;`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "raw_sql_delete",
				line: 3,
			},
		]);
	});

	it("resolves a direct declaration alias of the event table", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
const events = approvalWorkflowEvent;
db.delete(events);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 3,
			},
		]);
	});

	it("resolves transitive declaration aliases of the event table", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
const first = approvalWorkflowEvent;
const events = first;
db.update(events);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_update",
				line: 4,
			},
		]);
	});

	it("resolves a renamed default-valued destructuring declaration", async () => {
		const source = `import * as schema from "@/db/schema";
import { db } from "@/db";
const { approvalWorkflowEvent: events = fallbackTable } = schema;
db.delete(events);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 4,
			},
		]);
	});

	it("resolves direct and transitive assignment aliases", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let first;
let events;
first = approvalWorkflowEvent;
events = first;
db.update(events);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_update",
				line: 6,
			},
		]);
	});

	it("resolves every simple chained assignment without aliasing compound assignments", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let first;
let second;
let compound = otherTable;
first = second = approvalWorkflowEvent;
compound += approvalWorkflowEvent;
db.delete(first);
db.update(second);
db.delete(compound);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 7,
			},
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_update",
				line: 8,
			},
		]);
	});

	it.each([
		"({ approvalWorkflowEvent: events = fallbackTable } = schema);",
		"({ approvalWorkflowEvent } = schema);",
	] as const)("resolves a destructuring assignment: %s", async (assignment) => {
		const localName = assignment.includes(": events")
			? "events"
			: "approvalWorkflowEvent";
		const source = `import * as schema from "@/db/schema";
import { db } from "@/db";
let events;
let approvalWorkflowEvent;
${assignment}
db.delete(${localName});`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 6,
			},
		]);
	});

	it("uses the latest write strictly before each mutable alias use", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let table = otherTable;
db.update(table);
table = approvalWorkflowEvent;
db.delete(table);
table = otherTable;
db.update(table);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 5,
			},
		]);
	});

	it.each([
		[
			"if else",
			`if (condition) table = approvalWorkflowEvent;
else table = otherTable;`,
		],
		["one-branch conditional", "if (condition) table = approvalWorkflowEvent;"],
		["loop", "for (const value of values) table = approvalWorkflowEvent;"],
		[
			"try catch",
			`try { table = approvalWorkflowEvent; }
catch { table = otherTable; }`,
		],
		[
			"switch",
			`switch (choice) {
	case "protected":
		table = approvalWorkflowEvent;
		break;
	default:
		table = otherTable;
}`,
		],
	] as const)("keeps a protected write from any %s path", async (_name, branch) => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let table = otherTable;
${branch}
db.delete(table);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: source.split("\n").length,
			},
		]);
	});

	it("lets an unconditional reassignment away clear conditional protection", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let table = otherTable;
if (condition) table = approvalWorkflowEvent;
table = otherTable;
db.delete(table);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual(
			[],
		);
	});

	it.each([
		"condition && (table = otherTable);",
		"condition || (table = otherTable);",
		"condition ?? (table = otherTable);",
	] as const)("keeps protection across a short-circuit write: %s", async (branch) => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let table = approvalWorkflowEvent;
${branch}
db.delete(table);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 4,
			},
		]);
	});

	it("lets a finally overwrite clear protected provenance after its try statement", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let table = approvalWorkflowEvent;
try {
} finally {
	table = otherTable;
}
db.delete(table);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual(
			[],
		);
	});

	it("keeps a try-only overwrite conditional after the try statement", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let table = approvalWorkflowEvent;
try {
	table = otherTable;
} catch {
}
db.delete(table);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 7,
			},
		]);
	});

	it("requires known database provenance for Drizzle update and delete receivers", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
db.update(approvalWorkflowEvent);
const dbAlias = db;
dbAlias.delete(approvalWorkflowEvent);
formatter.update(approvalWorkflowEvent);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_update",
				line: 2,
			},
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 4,
			},
		]);
	});

	it("indexes typed destructured database parameters without trusting unrelated objects", async () => {
		const source = `import type { ApprovalDbService } from "@/lib/approvals/server/types";
function mutate({ db: connection }: ApprovalDbService) {
	connection.execute("delete from approval_workflow_event");
}
function nested({ service: { db: nestedConnection } }: { service: ApprovalDbService }) {
	nestedConnection.execute("update approval_workflow_event set version = 2");
}
function unrelated({ db }: { db: { execute(sql: string): unknown } }) {
	db.execute("delete from approval_workflow_event");
}`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				kind: "raw_sql_delete",
				line: 3,
			},
			{
				column: 2,
				fileName: FILE_NAME,
				kind: "raw_sql_update",
				line: 6,
			},
		]);
	});

	it.each([
		[
			"database import",
			`import { db } from "@/db";
db.execute("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"pg PoolClient type",
			`import type { PoolClient } from "pg";
declare const client: PoolClient;
client.query("update approval_workflow_event set version = 2");`,
			"raw_sql_update",
		],
		[
			"aliased pg Pool construction",
			`import * as pg from "pg";
const pool = new pg.Pool();
const client = pool;
client["query"]("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"Drizzle NodePgDatabase type",
			`import type { NodePgDatabase } from "drizzle-orm/node-postgres";
declare const database: NodePgDatabase;
database.execute("update approval_workflow_event set version = 2");`,
			"raw_sql_update",
		],
		[
			"qualified Drizzle NodePgDatabase type",
			`import type * as nodePg from "drizzle-orm/node-postgres";
declare const database: nodePg.NodePgDatabase;
database.execute("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"initialized Drizzle NodePgDatabase type",
			`import type { NodePgDatabase } from "drizzle-orm/node-postgres";
declare function createDatabase(): NodePgDatabase;
const database: NodePgDatabase = createDatabase();
database.execute("update approval_workflow_event set version = 2");`,
			"raw_sql_update",
		],
		[
			"ApprovalDbService db property",
			`import type { ApprovalDbService } from "@/lib/approvals/server/types";
declare const service: ApprovalDbService;
const serviceAlias = service;
serviceAlias.db.execute("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"ApprovalDbService indexed db type",
			`import type { ApprovalDbService } from "@/lib/approvals/server/types";
declare const database: ApprovalDbService["db"];
database.execute("update approval_workflow_event set version = 2");`,
			"raw_sql_update",
		],
	] as const)("trusts a known %s receiver", async (_name, source, kind) => {
		const result = await analyzeApprovalWorkflowEventMutations(source, FILE_NAME);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({ fileName: FILE_NAME, kind });
	});

	it.each([
		[
			"named alias construction",
			`import { Client as PgClient } from "pg";
const client = new PgClient();
client.query("delete from approval_workflow_event");`,
		],
		[
			"namespace construction",
			`import * as pg from "pg";
const client = new pg.Client();
client.query("delete from approval_workflow_event");`,
		],
		[
			"typed declaration",
			`import type { Client as PgClient } from "pg";
declare const client: PgClient;
client.query("delete from approval_workflow_event");`,
		],
		[
			"qualified typed declaration",
			`import type * as pg from "pg";
declare const client: pg.Client;
client.query("delete from approval_workflow_event");`,
		],
	] as const)(
		"tracks a trusted pg Client receiver from %s",
		async (_name, source) => {
			expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
				{
					column: 1,
					fileName: FILE_NAME,
					kind: "raw_sql_delete",
					line: 3,
				},
			]);
		},
	);

	it("does not trust pg Client names from unrelated sources", async () => {
		const source = `import { Client } from "unrelated-pg";
import * as pg from "unrelated-pg-namespace";
const importedClient = new Client();
const namespaceClient = new pg.Client();
importedClient.query("delete from approval_workflow_event");
namespaceClient.query("delete from approval_workflow_event");`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual(
			[],
		);
	});

	it.each([
		[
			"named alias factory",
			`import { drizzle as createDb } from "drizzle-orm/node-postgres";
import { approvalWorkflowEvent } from "@/db";
const database = createDb(client);
database.delete(approvalWorkflowEvent);`,
		],
		[
			"namespace factory",
			`import * as nodePg from "drizzle-orm/node-postgres";
import { approvalWorkflowEvent } from "@/db";
const database = nodePg.drizzle(client);
database.delete(approvalWorkflowEvent);`,
		],
	] as const)(
		"tracks a locally constructed Drizzle receiver from a trusted %s",
		async (_name, source) => {
			expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
				{
					column: 1,
					fileName: FILE_NAME,
					kind: "drizzle_delete",
					line: 4,
				},
			]);
		},
	);

	it("does not trust local or unrelated drizzle factories", async () => {
		const source = `import { drizzle as importedDrizzle } from "unrelated-drizzle";
import * as unrelated from "unrelated-drizzle-namespace";
import { approvalWorkflowEvent } from "@/db";
function drizzle() { return formatter; }
const localDatabase = drizzle(client);
const importedDatabase = importedDrizzle(client);
const namespaceDatabase = unrelated.drizzle(client);
localDatabase.delete(approvalWorkflowEvent);
importedDatabase.delete(approvalWorkflowEvent);
namespaceDatabase.delete(approvalWorkflowEvent);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual(
			[],
		);
	});

	it.each([
		[
			"named alias factory",
			`import { drizzle as createDb } from "drizzle-orm/bun-sql";
import { approvalWorkflowEvent } from "@/db";
const database = createDb(client);
database.delete(approvalWorkflowEvent);`,
			"drizzle_delete",
		],
		[
			"namespace factory",
			`import * as bunSql from "drizzle-orm/bun-sql";
import { approvalWorkflowEvent } from "@/db";
const database = bunSql.drizzle(client);
database.update(approvalWorkflowEvent);`,
			"drizzle_update",
		],
		[
			"BunSQLDatabase type",
			`import type { BunSQLDatabase } from "drizzle-orm/bun-sql";
declare const database: BunSQLDatabase;
database.execute("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"qualified BunSQLDatabase type",
			`import type * as bunSql from "drizzle-orm/bun-sql";
declare const database: bunSql.BunSQLDatabase;
database.execute("update approval_workflow_event set version = 2");`,
			"raw_sql_update",
		],
		[
			"imported BunSQLDatabase type",
			`declare const database: import("drizzle-orm/bun-sql").BunSQLDatabase;
database.execute("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
	] as const)("detects a mutation through a Drizzle bun-sql %s", async (_name, source, kind) => {
		const result = await analyzeApprovalWorkflowEventMutations(source, FILE_NAME);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({ fileName: FILE_NAME, kind });
	});

	it.each([
		[
			"constructed SQL unsafe()",
			`import { SQL as BunSql } from "bun";
const client = new BunSql();
client.unsafe("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"namespace-constructed SQL unsafe()",
			`import * as bun from "bun";
const client = new bun.SQL();
client.unsafe("update approval_workflow_event set version = 2");`,
			"raw_sql_update",
		],
		[
			"constructed SQL tagged template",
			`import { SQL } from "bun";
const client = new SQL();
await client\`delete from approval_workflow_event\`;`,
			"raw_sql_delete",
		],
		[
			"default sql tagged template",
			`import { sql } from "bun";
await sql\`update approval_workflow_event set version = 2\`;`,
			"raw_sql_update",
		],
		[
			"default sql unsafe()",
			`import { sql as query } from "bun";
query["unsafe"]("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"SQL typed declaration",
			`import type { SQL } from "bun";
declare const client: SQL;
client.unsafe("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"qualified ReservedSQL type",
			`import type * as bun from "bun";
declare const client: bun.ReservedSQL;
await client\`delete from approval_workflow_event\`;`,
			"raw_sql_delete",
		],
		[
			"imported TransactionSQL type",
			`declare const tx: import("bun").TransactionSQL;
tx.unsafe("update approval_workflow_event set version = 2");`,
			"raw_sql_update",
		],
		[
			"global Bun.SQL construction",
			`const client = new Bun.SQL();
client.unsafe("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"global Bun.sql tagged template",
			"await Bun.sql`delete from approval_workflow_event`;",
			"raw_sql_delete",
		],
		[
			"begin() transaction client",
			`import { sql } from "bun";
await sql.begin(async (tx) => {
	await tx\`delete from approval_workflow_event\`;
});`,
			"raw_sql_delete",
		],
		[
			"reserve() connection",
			`import { sql } from "bun";
const reserved = await sql.reserve();
reserved.unsafe("delete from approval_workflow_event");`,
			"raw_sql_delete",
		],
		[
			"begin() transaction client with options",
			`import { SQL } from "bun";
const client = new SQL();
await client.begin("read write", (tx) => tx.unsafe("delete from approval_workflow_event"));`,
			"raw_sql_delete",
		],
	] as const)("detects a mutation through a Bun %s", async (_name, source, kind) => {
		const result = await analyzeApprovalWorkflowEventMutations(source, FILE_NAME);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({ fileName: FILE_NAME, kind });
	});

	it("does not trust Bun SQL names from unrelated sources or shadowed globals", async () => {
		const source = `import { SQL, sql } from "unrelated-bun";
import * as bun from "unrelated-bun-namespace";
import { drizzle } from "unrelated-drizzle/bun-sql";
import { approvalWorkflowEvent } from "@/db";
const Bun = { SQL: class {}, sql: (strings: TemplateStringsArray) => strings };
const importedClient = new SQL();
const namespaceClient = new bun.SQL();
const shadowedClient = new Bun.SQL();
importedClient.unsafe("delete from approval_workflow_event");
namespaceClient.unsafe("delete from approval_workflow_event");
shadowedClient.unsafe("delete from approval_workflow_event");
await sql\`delete from approval_workflow_event\`;
await Bun.sql\`delete from approval_workflow_event\`;
drizzle(client).delete(approvalWorkflowEvent);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual(
			[],
		);
	});

	it.each([
		["relative", "./ports"],
		["alias", "@/lib/approvals/workflow/ports"],
	] as const)(
		"recognizes aliased workflow DB types from an approved %s module",
		async (_name, moduleName) => {
			const source = `import type {
	ApprovalDbService as WorkflowDbService,
	ApprovalTransactionClient as Transaction,
} from "${moduleName}";
declare const service: WorkflowDbService;
declare const transaction: Transaction;
service.db.execute("delete from approval_workflow_event");
transaction.execute("update approval_workflow_event set version = 2");`;

			expect(
				await analyzeApprovalWorkflowEventMutations(source, WORKFLOW_FILE_NAME),
			).toEqual([
				{
					column: 1,
					fileName: WORKFLOW_FILE_NAME,
					kind: "raw_sql_delete",
					line: 7,
				},
				{
					column: 1,
					fileName: WORKFLOW_FILE_NAME,
					kind: "raw_sql_update",
					line: 8,
				},
			]);
		},
	);

	it.each(["workflow-ports-lookalike", "@/lib/approvals/other/ports"] as const)(
		"does not trust workflow DB type names from unrelated module %s",
		async (moduleName) => {
			const source = `import type {
	ApprovalDbService,
	ApprovalTransactionClient,
} from "${moduleName}";
declare const service: ApprovalDbService;
declare const transaction: ApprovalTransactionClient;
service.db.execute("delete from approval_workflow_event");
transaction.execute("update approval_workflow_event set version = 2");`;

			expect(
				await analyzeApprovalWorkflowEventMutations(source, WORKFLOW_FILE_NAME),
			).toEqual([]);
		},
	);

	it("does not trust an unrelated query or execute receiver", async () => {
		const source = `declare const runner: {
	query(sql: string): unknown;
	execute(sql: string): unknown;
};
runner.query("update approval_workflow_event set version = 2");
runner.execute("delete from approval_workflow_event");`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual(
			[],
		);
	});

	it("trusts db only on the @/db namespace, not a schema namespace", async () => {
		const source = `import * as database from "@/db";
import * as schema from "@/db/schema";
database.db.execute("delete from approval_workflow_event");
schema.db.execute("update approval_workflow_event set version = 2");`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "raw_sql_delete",
				line: 3,
			},
		]);
	});

	it("evaluates constant and aliased substitutions in a Drizzle SQL tag", async () => {
		const source = `import { sql } from "drizzle-orm";
const action = "up" + "date";
const tableName = "approval_workflow_event";
const target = tableName;
sql\`\${action} \${target} set version = 2\`;`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "raw_sql_update",
				line: 5,
			},
		]);
	});

	it("evaluates constant concatenated SQL passed through an alias", async () => {
		const source = `import { db } from "@/db";
const target = "approval_workflow" + "_event";
const statement = "delete from " + target;
const aliasedStatement = statement;
db.execute(aliasedStatement);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "raw_sql_delete",
				line: 5,
			},
		]);
	});

	it.each([
		`import { sql } from "drizzle-orm";
declare const dynamicTable: string;
sql\`delete from \${dynamicTable}\`;`,
		`import { db } from "@/db";
declare const dynamicSql: string;
db.execute("update " + dynamicSql);`,
	] as const)("does not infer a mutation from dynamic SQL", async (source) => {
		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual(
			[],
		);
	});

	it.each([
		[
			`import { sql } from "drizzle-orm";
const raw = sql["raw"];
const rawAlias = raw;
rawAlias("delete from approval_workflow_event");`,
			4,
		],
		[
			`import { sql } from "drizzle-orm";
let raw;
raw = sql.raw;
const rawAlias = raw;
rawAlias("delete from approval_workflow_event");`,
			5,
		],
	] as const)("resolves a direct or assigned sql.raw alias", async (source, line) => {
		const result = await analyzeApprovalWorkflowEventMutations(source, FILE_NAME);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({ kind: "raw_sql_delete", line });
	});

	it("returns exact sorted and deduplicated violations for bracket calls", async () => {
		const source = `import { sql } from "drizzle-orm";
import { approvalWorkflowEvent, db } from "@/db";
sql\`update approval_workflow_event set version = 2; delete from approval_workflow_event; delete from approval_workflow_event\`;
db["delete"](approvalWorkflowEvent);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "raw_sql_delete",
				line: 3,
			},
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "raw_sql_update",
				line: 3,
			},
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 4,
			},
		]);
	});

	it("honors nested and loop-local shadowing", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
function nested(approvalWorkflowEvent: unknown) {
	db.update(approvalWorkflowEvent);
}
for (const approvalWorkflowEvent of tables) db.delete(approvalWorkflowEvent);
db.delete(approvalWorkflowEvent);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 6,
			},
		]);
	});

	it("retains protection across a for-of assignment target", async () => {
		const source = `import { approvalWorkflowEvent, db } from "@/db";
let events = approvalWorkflowEvent;
for (events of tables) {
	db.update(events);
}
db.delete(events);`;

		expect(await analyzeApprovalWorkflowEventMutations(source, FILE_NAME)).toEqual([
			{
				column: 2,
				fileName: FILE_NAME,
				kind: "drizzle_update",
				line: 4,
			},
			{
				column: 1,
				fileName: FILE_NAME,
				kind: "drizzle_delete",
				line: 6,
			},
		]);
	});

	it("rethrows analysis limits as deterministic guard failures", async () => {
		const source = [
			'import { db } from "@/db";',
			'const sql0 = "delete from approval_workflow_event";',
			...Array.from(
				{ length: 128 },
				(_, index) => `const sql${index + 1} = sql${index};`,
			),
			"db.execute(sql128);",
		].join("\n");
		let error: unknown;

		try {
			await analyzeApprovalWorkflowEventMutations(source, FILE_NAME);
		} catch (caught) {
			error = caught;
		}

		expect(error).toMatchObject({
			cause: {
				code: "APPROVAL_WORKFLOW_EVENT_ANALYSIS_LIMIT",
				limit: "constant_evaluator_depth",
			},
			message:
				`Approval workflow event mutation analysis failed at ${FILE_NAME}:131:1: ` +
				"Approval workflow event analysis limit exceeded: constant_evaluator_depth",
		});
	});
});
