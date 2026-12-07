import { describe, expect, it } from "vitest";
import type { db } from "@/db";
import { AuditAction } from "@/lib/audit-logger";
import { ownedRecordSources } from "@/lib/personal-data-export/collectors/audit-log";
import { renderDisclosureInventory } from "./disclosure-inventory";
import { auditDeclarations, auditRuleOf, entityIdNames, personEntityTypes } from "./index";

describe("audit rules (#2207)", () => {
	it("pins the disclosure inventory a privacy reviewer approves", async () => {
		await expect(renderDisclosureInventory()).toMatchFileSnapshot("./disclosure-inventory.md");
	});

	it("looks up a generic verb only with its entity type", () => {
		expect(auditRuleOf({ entityType: "work_period", action: "update" })?.entries).toBe("shown");
		expect(auditRuleOf({ entityType: "shift_request", action: "cancel" })?.entries).toBe("shown");
		expect(auditRuleOf({ entityType: "approval_request", action: "cancel" })?.entries).toBe(
			"withheld",
		);
		expect(auditRuleOf({ entityType: "approval_request", action: "update" })).toBeUndefined();
	});

	it("has no rule for an undeclared action, not even one named like an object member", () => {
		for (const action of ["employee.undeclared", "constructor", "toString"]) {
			expect(auditRuleOf({ entityType: "employee", action }), action).toBeUndefined();
		}
		expect(entityIdNames("constructor")).toBe("other");
	});

	it("names the entity types whose entity_id is an employee", () => {
		expect(personEntityTypes().toSorted()).toEqual([
			"employee",
			"permission",
			"schedule",
			"vacation",
		]);
	});

	it("has an owner source in the export for every owned-record entity type, and no other", () => {
		// The sources only build queries when asked for owners, so no database is needed.
		const sources = ownedRecordSources({} as typeof db, "org");
		const declared = [...auditDeclarations.entityTypes.keys()].filter(
			(type) => entityIdNames(type) === "owned-record",
		);
		expect([...new Set(sources.flatMap((source) => source.types))].toSorted()).toEqual(
			declared.toSorted(),
		);
	});

	// Remove a line when its writer stops storing the actor there; never add one (ADR 0018).
	it("stores the actor in employee_id for no action beyond the closed set", () => {
		const { actions, pairs, prefixes } = auditDeclarations;
		const actorActions = [...actions, ...pairs, ...prefixes].flatMap(([name, rule]) =>
			rule.employeeIdIsActor ? [name] : [],
		);
		expect(actorActions.toSorted()).toEqual([
			"approval_chain.",
			"approval_escalation.transferred",
			"approval_policy.",
			"report_share_link.created",
			"travel_expense.allowance_override_authorized",
			"travel_expense.allowance_override_revoked",
			"travel_expense.policy_version_activated",
			"travel_expense.policy_version_withdrawn",
			"travel_expense.reference_rate_approved",
			"travel_expense.reference_rate_revoked",
			"travel_expense.reimbursement_currency_updated",
			"travel_expense.reopened",
			"travel_expense.returned",
		]);
		// The two prefixes cover stored rows; of the actions still written, only these are under them.
		const underPrefix = Object.values(AuditAction).filter(
			(action) =>
				auditRuleOf({ entityType: "any", action })?.employeeIdIsActor && !actions.has(action),
		);
		expect(underPrefix.toSorted()).toEqual([
			"approval_chain.approved",
			"approval_chain.created",
			"approval_chain.rejected",
			"approval_chain.stage_approved",
			"approval_chain.stage_auto_approved",
			"approval_chain.stage_rejected",
			"approval_chain.stage_request_created",
			"approval_policy.matched",
			"approval_policy.no_match_fallback",
		]);
	});
});
