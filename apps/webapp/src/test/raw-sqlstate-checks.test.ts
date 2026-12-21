import { describe, expect, it } from "vitest";
import { readProductionSourceFiles } from "./production-source";
import { findRawSqlStateChecks } from "./raw-sqlstate-checks";

function check(text: string) {
	return findRawSqlStateChecks({ path: "src/lib/example.ts", text }).map((finding) => finding.text);
}

describe("raw SQLSTATE check detection", () => {
	it("detects a .code comparison with a SQLSTATE literal", () => {
		expect(check(`if (error.code === "23505") return true;`)).toHaveLength(1);
		expect(check(`return cause?.code === '23P01';`)).toHaveLength(1);
		expect(check(`if (current.code !== "40001") continue;`)).toHaveLength(1);
		expect(check("if (error.code == `55P03`) retry();")).toHaveLength(1);
	});

	it("detects a cast .code read and a reversed comparison", () => {
		expect(check(`if ((error as { code?: string }).code === "23505") {}`)).toHaveLength(1);
		expect(check(`if ("23505" === error.cause?.code) {}`)).toHaveLength(1);
		expect(check(`if (error["code"] === "23503") {}`)).toHaveLength(1);
	});

	it("detects a .code comparison with a SQLSTATE constant", () => {
		expect(check(`return error.code === PG_UNIQUE_VIOLATION;`)).toHaveLength(1);
		expect(check(`if (value.code !== MONTH_CLOSED_SQLSTATE) return null;`)).toHaveLength(1);
	});

	it("detects a hand-rolled SQLSTATE pattern", () => {
		expect(check(`const SQLSTATE = /^[0-9A-Z]{5}$/;`)).toHaveLength(1);
	});

	it("leaves the canonical helper and unrelated codes alone", () => {
		expect(check(`if (extractPostgresSqlState(error) === "23505") {}`)).toEqual([]);
		expect(check(`if (isPostgresError(error, "23505", "idx")) {}`)).toEqual([]);
		expect(check(`if (result.code === "collision") {}`)).toEqual([]);
		expect(check(`if (error.code === "ECONNREFUSED") {}`)).toEqual([]);
		expect(check(`if (response.status === 404) {}`)).toEqual([]);
		expect(
			findRawSqlStateChecks({
				path: "src/db/postgres-error.ts",
				text: `const SQLSTATE = /^[0-9A-Z]{5}$/; if (x.code === "23505") {}`,
			}),
		).toEqual([]);
	});
});

describe("production SQLSTATE checks", () => {
	it("read SQLSTATEs through @/db/postgres-error, never a raw .code", () => {
		const findings = readProductionSourceFiles().flatMap(findRawSqlStateChecks);
		expect(
			findings.map((finding) => `${finding.path}:${finding.line} ${finding.rule}: ${finding.text}`),
		).toEqual([]);
	});
});
