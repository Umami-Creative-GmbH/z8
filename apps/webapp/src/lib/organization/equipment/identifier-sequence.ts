import "server-only";
import { and, eq, or, sql } from "drizzle-orm";
import type { db as database } from "@/db";
import { equipmentIdentifierSequence, equipmentItem } from "@/db/schema/equipment";
import { DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX } from "./contracts";
import type { EquipmentTransaction } from "./setup";

const MAX_SEQUENCE_VALUE = 2_147_483_647;

/**
 * Effective prefix for generated equipment identifiers (#2180): the type's
 * configured uppercase prefix, or the fixed fallback `EQ`.
 */
export function resolveEquipmentIdentifierPrefix(customPrefix: string | null | undefined): string {
	return customPrefix ?? DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX;
}

/** Formats `<PREFIX>-<zero-padded 4+ digits>`, expanding naturally past 9999. */
export function formatEquipmentIdentifier(prefix: string, value: number): string {
	return `${prefix}-${String(value).padStart(4, "0")}`;
}

/** Pure helper that advances past any already-taken lowercase `identifier_key`. */
function computeNextFreeEquipmentIdentifiers(
	prefix: string,
	count: number,
	lastValue: number,
	takenKeys: ReadonlySet<string>,
): { identifiers: string[]; lastValue: number } {
	if (count <= 0) return { identifiers: [], lastValue };
	const identifiers: string[] = [];
	let current = lastValue;
	while (identifiers.length < count) {
		if (current >= MAX_SEQUENCE_VALUE) {
			throw new Error(`Equipment identifier sequence exhausted for prefix ${prefix}.`);
		}
		current += 1;
		const candidate = formatEquipmentIdentifier(prefix, current);
		if (!takenKeys.has(candidate.toLowerCase())) {
			identifiers.push(candidate);
		}
	}
	return { identifiers, lastValue: current };
}

/** SQL filter matching numeric keys above `lastValue` for one prefix; CASE guards the bigint cast. */
function collidingKeysPredicate(prefix: string, lastValue: number) {
	const prefixLower = `${prefix.toLowerCase()}-`;
	const suffixStart = prefixLower.length + 1;
	return and(
		sql`starts_with(${equipmentItem.identifierKey}, ${prefixLower})`,
		sql`case when substr(${equipmentItem.identifierKey}, ${suffixStart}) ~ '^[0-9]+$' and length(substr(${equipmentItem.identifierKey}, ${suffixStart})) <= 10 then substr(${equipmentItem.identifierKey}, ${suffixStart})::bigint > ${lastValue} else false end`,
	);
}

/**
 * Computes the next `count` collision-free formatted identifiers for `prefix`,
 * starting after `lastValue` and skipping any `identifier_key` already reserved
 * by manual, archived, or retired items. Does not mutate the database.
 */
async function findNextFreeEquipmentIdentifiers(
	db: Pick<typeof database, "select">,
	organizationId: string,
	prefix: string,
	count: number,
	knownLastValue?: number,
): Promise<{ identifiers: string[]; lastValue: number }> {
	let lastValue = knownLastValue;
	if (lastValue === undefined) {
		const [row] = await db
			.select({ lastValue: equipmentIdentifierSequence.lastValue })
			.from(equipmentIdentifierSequence)
			.where(
				and(
					eq(equipmentIdentifierSequence.organizationId, organizationId),
					eq(equipmentIdentifierSequence.prefix, prefix),
				),
			);
		lastValue = row?.lastValue ?? 0;
	}
	if (count <= 0) return { identifiers: [], lastValue };

	const existing = await db
		.select({ identifierKey: equipmentItem.identifierKey })
		.from(equipmentItem)
		.where(
			and(
				eq(equipmentItem.organizationId, organizationId),
				collidingKeysPredicate(prefix, lastValue),
			),
		);

	const taken = new Set(existing.map((row) => row.identifierKey));
	return computeNextFreeEquipmentIdentifiers(prefix, count, lastValue, taken);
}

/**
 * Read-only provisional previews computed from already-loaded item keys (only
 * one sequence query, zero extra `equipment_item` queries).
 */
export async function peekEquipmentIdentifierPreviewsFromKeys(
	db: Pick<typeof database, "select">,
	organizationId: string,
	prefixes: Iterable<string>,
	existingIdentifierKeys: Iterable<string>,
): Promise<Map<string, string>> {
	const uniquePrefixes = [...new Set(prefixes)];
	const previews = new Map<string, string>();
	if (uniquePrefixes.length === 0) return previews;

	const sequenceRows = await db
		.select({
			prefix: equipmentIdentifierSequence.prefix,
			lastValue: equipmentIdentifierSequence.lastValue,
		})
		.from(equipmentIdentifierSequence)
		.where(eq(equipmentIdentifierSequence.organizationId, organizationId));
	const counters = new Map(sequenceRows.map((row) => [row.prefix, row.lastValue]));
	const taken = new Set(existingIdentifierKeys);

	for (const prefix of uniquePrefixes) {
		const { identifiers } = computeNextFreeEquipmentIdentifiers(
			prefix,
			1,
			counters.get(prefix) ?? 0,
			taken,
		);
		if (identifiers[0]) previews.set(prefix, identifiers[0]);
	}
	return previews;
}

/**
 * Read-only provisional previews of the next free identifier for each given
 * prefix using at most two batched queries (one for sequences, one for any
 * colliding keys across all requested prefixes).
 */
export async function peekEquipmentIdentifierPreviews(
	db: Pick<typeof database, "select">,
	organizationId: string,
	prefixes: Iterable<string>,
): Promise<Map<string, string>> {
	const uniquePrefixes = [...new Set(prefixes)];
	const previews = new Map<string, string>();
	if (uniquePrefixes.length === 0) return previews;

	const sequenceRows = await db
		.select({
			prefix: equipmentIdentifierSequence.prefix,
			lastValue: equipmentIdentifierSequence.lastValue,
		})
		.from(equipmentIdentifierSequence)
		.where(eq(equipmentIdentifierSequence.organizationId, organizationId));
	const counters = new Map(sequenceRows.map((row) => [row.prefix, row.lastValue]));

	const predicates = uniquePrefixes.map((prefix) =>
		collidingKeysPredicate(prefix, counters.get(prefix) ?? 0),
	);
	const existing = await db
		.select({ identifierKey: equipmentItem.identifierKey })
		.from(equipmentItem)
		.where(
			and(
				eq(equipmentItem.organizationId, organizationId),
				predicates.length === 1 ? predicates[0] : or(...predicates),
			),
		);
	const taken = new Set(existing.map((row) => row.identifierKey));

	for (const prefix of uniquePrefixes) {
		const { identifiers } = computeNextFreeEquipmentIdentifiers(
			prefix,
			1,
			counters.get(prefix) ?? 0,
			taken,
		);
		if (identifiers[0]) previews.set(prefix, identifiers[0]);
	}
	return previews;
}

/**
 * Allocates `count` collision-free equipment identifiers for `prefix` and
 * persists the updated sequence counter. Callers must already hold
 * `lockEquipmentOrganization(tx, organizationId)` and have completed replay
 * lookup first.
 */
export async function allocateEquipmentIdentifiers(
	tx: Pick<EquipmentTransaction, "select" | "insert">,
	input: {
		organizationId: string;
		prefix: string;
		count: number;
		now: Date;
	},
): Promise<string[]> {
	const { identifiers, lastValue } = await findNextFreeEquipmentIdentifiers(
		tx,
		input.organizationId,
		input.prefix,
		input.count,
	);
	if (identifiers.length === 0) return identifiers;

	await tx
		.insert(equipmentIdentifierSequence)
		.values({
			organizationId: input.organizationId,
			prefix: input.prefix,
			lastValue,
			updatedAt: input.now,
		})
		.onConflictDoUpdate({
			target: [equipmentIdentifierSequence.organizationId, equipmentIdentifierSequence.prefix],
			set: {
				lastValue,
				updatedAt: input.now,
			},
		});

	return identifiers;
}
