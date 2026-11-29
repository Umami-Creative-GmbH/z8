/** A parsed input value, or the code of the one rule it broke. Pure and client-safe. */
export type Parsed<T, Code extends string> = { ok: true; value: T } | { ok: false; code: Code };
