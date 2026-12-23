import { isPostgresError } from "@/db/postgres-error";

/**
 * Whether a write failed on one named database constraint, looking through the
 * causes a driver or Effect wrapper adds. `23505` is a unique violation (a
 * taken name), `23503` a foreign key violation (a row still referenced).
 */
export function isConstraintViolation(
	error: unknown,
	code: "23505" | "23503",
	constraints: string | readonly string[],
): boolean {
	return isPostgresError(error, code, constraints);
}
