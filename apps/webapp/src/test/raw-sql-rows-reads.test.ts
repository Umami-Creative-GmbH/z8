import { describe, expect, it } from "vitest";
import { readProductionSourceFiles } from "./production-source";
import { findRawSqlRowsReads } from "./raw-sql-rows-reads";

function check(text: string) {
	return findRawSqlRowsReads({ path: "src/lib/example.ts", text }).map((finding) => finding.rule);
}

describe("raw SQL rows read detection", () => {
	it("detects .rows on a variable bound to an execute() result", () => {
		expect(
			check(`const result = await tx.execute(sql\`select 1\`);\nreturn result.rows[0];`),
		).toHaveLength(1);
		expect(
			check(`let res: QueryResult<Row> = await db.execute<Row>(query);\nres?.rows.map(f);`),
		).toHaveLength(1);
		expect(check(`const r = await this.db.execute(q);\nconst n = r.rows.length;`)).toHaveLength(1);
	});

	it("detects .rows on an awaited execute() call", () => {
		expect(check(`const rows = (await db.execute(sql\`select 1\`)).rows;`)).toHaveLength(1);
	});

	it("detects { rows } destructuring of an execute() result", () => {
		expect(check(`const { rows } = await db.execute(sql\`select 1\`);`)).toHaveLength(1);
		expect(check(`const { rows: found } = await tx.execute(query);`)).toHaveLength(1);
	});

	it("detects hand-rolled untyped readers", () => {
		expect(check(`if (!result || !("rows" in result)) return [];`)).toHaveLength(1);
		expect(
			check(`return isRecord(result) && Array.isArray(result.rows) ? result.rows : [];`),
		).toContain("a hand-rolled Array.isArray(… .rows) reader");
		expect(check(`const rows = (result as { rows?: unknown }).rows;`)).toHaveLength(1);
	});

	it("leaves sqlRows, readSqlRows and unrelated rows alone", () => {
		expect(
			check(`const result = await db.execute(sql\`select 1\`);\nreturn sqlRows(result)[0];`),
		).toEqual([]);
		expect(check(`const rows = readSqlRows(result) ?? [];`)).toEqual([]);
		expect(check(`table.getRowModel().rows.map((row) => row.id);`)).toEqual([]);
		expect(check(`const result = await pool.query(text);\nreturn result.rows;`)).toEqual([]);
		expect(
			findRawSqlRowsReads({
				path: "src/db/sql-rows.ts",
				text: `if ("rows" in result) return (result as { rows: T[] }).rows;`,
			}),
		).toEqual([]);
	});
});

describe("production raw SQL rows reads", () => {
	it("read execute() rows through @/db/sql-rows, never .rows", () => {
		const findings = readProductionSourceFiles().flatMap(findRawSqlRowsReads);
		expect(
			findings.map((finding) => `${finding.path}:${finding.line} ${finding.rule}: ${finding.text}`),
		).toEqual([]);
	});
});
