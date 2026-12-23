/** A failure as the pg driver reports it: named "error", with PostgreSQL's fields as properties. */
export function postgresFailure(message: string, fields: Record<string, unknown>): Error {
	const error = Object.assign(new Error(message), { severity: "ERROR", ...fields });
	error.name = "error";
	error.stack = `error: ${message}\n    at Parser.parseErrorMessage (/app/pg-protocol/dist/parser.js:285:98)`;
	return error;
}

/** A NOT NULL violation, whose `detail` repeats the whole row. */
export function notNullFailure(row: string[]): Error {
	return postgresFailure(
		'null value in column "token" of relation "session" violates not-null constraint',
		{
			code: "23502",
			detail: `Failing row contains (${row.join(", ")}).`,
			schema: "public",
			table: "session",
			column: "token",
			routine: "ExecConstraints",
		},
	);
}
