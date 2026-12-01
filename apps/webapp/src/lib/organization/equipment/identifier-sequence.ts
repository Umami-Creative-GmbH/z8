import "server-only";
import { and, eq, sql } from "drizzle-orm";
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

	const prefixLower = `${prefix.toLowerCase()}-`;
	const suffixStart = prefixLower.length + 1;
	// CASE guarantees PostgreSQL only casts suffixes that are 1..10 ASCII digits.
	const existing = await db
		.select({ identifierKey: equipmentItem.identifierKey })
		.from(equipmentItem)
		.where(
			and(
				eq(equipmentItem.organizationId, organizationId),
				sql`starts_with(${equipmentItem.identifierKey}, ${prefixLower})`,
				sql`case when substr(${equipmentItem.identifierKey}, ${suffixStart}) ~ '^[0-9]+$' and length(substr(${equipmentItem.identifierKey}, ${suffixStart})) <= 10 then substr(${equipmentItem.identifierKey}, ${suffixStart})::bigint > ${lastValue} else false end`,
			),
		);

	const taken = new Set(existing.map((row) => row.identifierKey));
	const identifiers: string[] = [];
	let current = lastValue;
	while (identifiers.length < count) {
		if (current >= MAX_SEQUENCE_VALUE) {
			throw new Error(`Equipment identifier sequence exhausted for prefix ${prefix}.`);
		}
		current += 1;
		const candidate = formatEquipmentIdentifier(prefix, current);
		if (!taken.has(candidate.toLowerCase())) {
			identifiers.push(candidate);
		}
	}
	return { identifiers, lastValue: current };
}

/**
 * Read-only provisional previews of the next free identifier for each given
 * prefix. Safe to run inside a single transaction connection (executes queries
 * sequentially).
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

	for (const prefix of uniquePrefixes) {
		const { identifiers } = await findNextFreeEquipmentIdentifiers(
			db,
			organizationId,
			prefix,
			1,
			counters.get(prefix) ?? 0,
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
