/**
 * What the personal data export shows of every audit action, and what each entity type names
 * (ADR 0018). `disclosure-inventory.md` lists the result for the privacy review.
 */

import type { AuditAction } from "@/lib/audit-logger";
import { auditEntityRules } from "./entities";
import { legacyActionRules, legacyPairRules, legacyPrefixRules } from "./legacy";
import type { AuditEntityRule, AuditRule } from "./types";

export type { AuditEntityRule, AuditRule } from "./types";

/** Every action needs a rule, its own or its prefix's: one without fails the type check here. */
const actionRules = { ...legacyActionRules } satisfies Record<
	Exclude<AuditAction, `${keyof typeof legacyPrefixRules}${string}`>,
	AuditRule
>;

const rulesByAction: ReadonlyMap<string, AuditRule> = new Map(Object.entries(actionRules));
const rulesByPair: ReadonlyMap<string, AuditRule> = new Map(Object.entries(legacyPairRules));
const rulesByPrefix = Object.entries(legacyPrefixRules);
const rulesByEntityType: ReadonlyMap<string, AuditEntityRule> = new Map(
	Object.entries(auditEntityRules),
);

/** Every declaration, as the disclosure inventory lists them. */
export const auditDeclarations = {
	actions: rulesByAction,
	pairs: rulesByPair,
	prefixes: new Map(rulesByPrefix) as ReadonlyMap<string, AuditRule>,
	entityTypes: rulesByEntityType,
};

/**
 * The rule of an audit row: its `entity_type:action` pair first, then its action, then the action's
 * prefix. Undefined for an undeclared action, whose entry the employee export withholds.
 */
export function auditRuleOf(row: { entityType: string; action: string }): AuditRule | undefined {
	return (
		rulesByPair.get(`${row.entityType}:${row.action}`) ??
		rulesByAction.get(row.action) ??
		rulesByPrefix.find(([prefix]) => row.action.startsWith(prefix))?.[1]
	);
}

/** The rule of an entity type; undefined for an undeclared one. */
export function auditEntityRuleOf(entityType: string): AuditEntityRule | undefined {
	return rulesByEntityType.get(entityType);
}

/** What the `entity_id` of a row with this entity type names. */
export function entityIdNames(entityType: string): AuditEntityRule["entityIdNames"] {
	return auditEntityRuleOf(entityType)?.entityIdNames ?? "other";
}

/** Entity types whose `entity_id` is the id of the employee the row is about. */
export function personEntityTypes(): string[] {
	return [...rulesByEntityType.keys()].filter((type) => entityIdNames(type) === "employee");
}
