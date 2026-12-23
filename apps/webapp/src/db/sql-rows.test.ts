import { describe, expect, expectTypeOf, it } from "vitest";
import { readSqlRows, sqlRows } from "./sql-rows";

type Row = { id: string };

describe("sqlRows", () => {
	it("returns Bun.SQL's native Array result itself", () => {
		const result: Row[] = [{ id: "a" }, { id: "b" }];
		expect(sqlRows(result)).toBe(result);
	});

	it("returns an Array subclass (Bun.SQL's result list) itself", () => {
		class ResultList<T> extends Array<T> {
			count = 1;
		}
		const result = ResultList.from([{ id: "a" }]) as ResultList<Row>;
		expect(sqlRows(result)).toBe(result);
	});

	it("returns the rows of a pg result or a { rows } unit-test mock", () => {
		const rows: Row[] = [{ id: "a" }];
		expect(sqlRows({ rows, rowCount: 1, command: "SELECT" })).toBe(rows);
		expect(sqlRows({ rows })).toBe(rows);
		expect(sqlRows({ rows: [] as Row[] })).toEqual([]);
	});

	it("infers the row type from either shape", () => {
		expectTypeOf(sqlRows({ rows: [] as Row[] })).toEqualTypeOf<Row[]>();
		expectTypeOf(sqlRows([] as Row[])).toEqualTypeOf<Row[]>();
	});

	it("adds nothing to Array or Object prototypes", () => {
		expect(Object.getOwnPropertyNames(Array.prototype)).not.toContain("rows");
		expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain("rows");
	});
});

describe("readSqlRows", () => {
	it("reads either shape from an untyped value", () => {
		const rows = [{ id: "a" }];
		expect(readSqlRows(rows)).toBe(rows);
		expect(readSqlRows({ rows })).toBe(rows);
	});

	it("returns undefined for anything else", () => {
		for (const value of [undefined, null, 1, "rows", {}, { rows: "x" }, { rows: null }]) {
			expect(readSqlRows(value)).toBe(undefined);
		}
	});
});
