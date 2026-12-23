import { describe, expect, it } from "vitest";
import {
	extractPostgresErrorCode as engineExtractPostgresErrorCode,
	extractPostgresErrorDetails as engineExtractPostgresErrorDetails,
	extractPostgresSqlState as engineExtractPostgresSqlState,
} from "../../scripts/boundary-migration-engine.js";
import {
	extractPostgresErrorDetails,
	extractPostgresSqlState,
	isPostgresError,
} from "./postgres-error";

/** What `pg` throws: the SQLSTATE in `.code`, no `.errno`. */
function pgError(code: string, fields: Record<string, unknown> = {}) {
	return Object.assign(new Error("duplicate key value violates unique constraint"), {
		code,
		severity: "ERROR",
		...fields,
	});
}

/** What Bun.SQL throws: the SQLSTATE in `.errno`, Bun's own error code in `.code`. */
function bunSqlError(errno: string, fields: Record<string, unknown> = {}) {
	return Object.assign(new Error("duplicate key value violates unique constraint"), {
		name: "PostgresError",
		code: "ERR_POSTGRES_SERVER_ERROR",
		errno,
		severity: "ERROR",
		...fields,
	});
}

/** How Drizzle (`DrizzleQueryError`) and Effect's `DatabaseError` wrap a driver error. */
function wrapped(cause: unknown, code?: string) {
	return Object.assign(new Error("Failed query: insert into ..."), {
		cause,
		...(code ? { code } : {}),
	});
}

const implementations = [
	{
		name: "webapp helper",
		sqlState: extractPostgresSqlState,
		details: extractPostgresErrorDetails,
	},
	{
		name: "boundary-aware migration engine",
		sqlState: (error: unknown) => engineExtractPostgresSqlState(error) ?? undefined,
		details: (error: unknown) => engineExtractPostgresErrorDetails(error) ?? undefined,
	},
];

describe.each(implementations)("PostgreSQL error extraction ($name)", ({ sqlState, details }) => {
	it("reads a pg error's SQLSTATE from .code", () => {
		expect(sqlState(pgError("23505"))).toBe("23505");
	});

	it("reads a Bun.SQL error's SQLSTATE from .errno, not its ERR_POSTGRES_* .code", () => {
		expect(sqlState(bunSqlError("23505"))).toBe("23505");
	});

	it("prefers .errno over .code on the same error", () => {
		expect(sqlState({ errno: "40001", code: "23505" })).toBe("40001");
	});

	it("walks Drizzle and Effect wrappers down the .cause chain", () => {
		expect(sqlState(wrapped(wrapped(pgError("23P01"))))).toBe("23P01");
		expect(sqlState(wrapped(wrapped(bunSqlError("40P01"))))).toBe("40P01");
	});

	it("skips a wrapper whose own .code is not a SQLSTATE", () => {
		expect(sqlState(wrapped(bunSqlError("55P03"), "ERR_POSTGRES_SERVER_ERROR"))).toBe("55P03");
		expect(sqlState(wrapped(pgError("57014"), "lock_timeout"))).toBe("57014");
	});

	it("ignores a Node system error's numeric errno and non-SQLSTATE codes", () => {
		expect(
			sqlState(Object.assign(new Error("connect"), { errno: -4078, code: "ECONNREFUSED" })),
		).toBe(undefined);
		expect(sqlState({ code: "2350" })).toBe(undefined);
		expect(sqlState({ code: "235055" })).toBe(undefined);
		expect(sqlState({ code: "23505 " })).toBe(undefined);
		expect(sqlState({ code: "23a05" })).toBe(undefined);
	});

	it("reads Z8's own SQLSTATEs", () => {
		expect(sqlState(wrapped(bunSqlError("Z8M01")))).toBe("Z8M01");
	});

	it("returns undefined for values that are not errors", () => {
		for (const value of [undefined, null, "23505", 23505, true, {}]) {
			expect(sqlState(value)).toBe(undefined);
			expect(details(value)).toBe(undefined);
		}
	});

	it("stops on a cause cycle", () => {
		const first: { cause?: unknown } = {};
		const second = { cause: first };
		first.cause = second;
		expect(sqlState(first)).toBe(undefined);
	});

	it("keeps the failing error's constraint, detail, table, column and schema", () => {
		const fields = {
			constraint: "employee_personnel_number_unique",
			detail: "Key (organization_id, personnel_number)=(o, 7) already exists.",
			table: "employee",
			column: "personnel_number",
			schema: "public",
		};
		for (const driverError of [pgError("23505", fields), bunSqlError("23505", fields)]) {
			expect(details(wrapped(driverError))).toEqual({
				sqlState: "23505",
				message: "duplicate key value violates unique constraint",
				...fields,
			});
		}
	});

	it("reads the fields from the error that carries the SQLSTATE, never from a wrapper", () => {
		const error = Object.assign(wrapped(bunSqlError("23503", { constraint: "fk_real" })), {
			constraint: "wrapper_constraint",
			detail: "wrapper detail",
		});
		expect(details(error)).toEqual({
			sqlState: "23503",
			message: "duplicate key value violates unique constraint",
			constraint: "fk_real",
		});
	});

	it("leaves out fields that are not strings", () => {
		expect(details({ code: "23505", constraint: 7, detail: null, table: undefined })).toEqual({
			sqlState: "23505",
		});
	});
});

describe("isPostgresError", () => {
	it("matches one SQLSTATE or any of several, on pg and Bun.SQL errors", () => {
		expect(isPostgresError(wrapped(pgError("23505")), "23505")).toBe(true);
		expect(isPostgresError(wrapped(bunSqlError("23505")), "23505")).toBe(true);
		expect(isPostgresError(bunSqlError("40P01"), ["40001", "40P01"])).toBe(true);
		expect(isPostgresError(bunSqlError("23503"), "23505")).toBe(false);
		expect(isPostgresError(new Error("boom"), "23505")).toBe(false);
	});

	it("matches a named constraint when one is given", () => {
		const error = wrapped(bunSqlError("23505", { constraint: "project_org_name_idx" }));
		expect(isPostgresError(error, "23505", "project_org_name_idx")).toBe(true);
		expect(isPostgresError(error, "23505", ["other_idx", "project_org_name_idx"])).toBe(true);
		expect(isPostgresError(error, "23505", "other_idx")).toBe(false);
		expect(isPostgresError(wrapped(bunSqlError("23505")), "23505", "project_org_name_idx")).toBe(
			false,
		);
	});
});

describe("boundary-aware migration engine compatibility", () => {
	it("keeps extractPostgresErrorCode as the SQLSTATE reader, returning null when there is none", () => {
		expect(engineExtractPostgresErrorCode(wrapped(bunSqlError("55P03")))).toBe("55P03");
		expect(engineExtractPostgresErrorCode(wrapped(pgError("57014")))).toBe("57014");
		expect(engineExtractPostgresErrorCode(new Error("boom"))).toBe(null);
		expect(engineExtractPostgresSqlState(new Error("boom"))).toBe(null);
		expect(engineExtractPostgresErrorDetails(new Error("boom"))).toBe(null);
	});
});
