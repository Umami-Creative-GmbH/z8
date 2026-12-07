/** #2207: the declarations say exactly what the collector's lists say. Goes with the lists. */

import { describe, expect, it } from "vitest";
import {
	ACTOR_IN_EMPLOYEE_ID_ACTIONS,
	CUSTOM_FIELD_VALUE_ACTIONS,
	EMPLOYEE_EXPORT_ACTIONS,
	EMPLOYEE_EXPORT_LEGACY_ACTIONS,
	PERSON_ENTITY_TYPES,
} from "@/lib/personal-data-export/collectors/audit-log";
import { auditDeclarations, type AuditRule, personEntityTypes } from "./index";

const { actions, pairs, prefixes } = auditDeclarations;
const namesWhere = (rules: ReadonlyMap<string, AuditRule>, matches: (rule: AuditRule) => boolean) =>
	new Set([...rules].flatMap(([name, rule]) => (matches(rule) ? [name] : [])));
const notWithheld = (rule: AuditRule) => rule.entries !== "withheld";

describe("audit rules against the lists they replace", () => {
	it("derives the same five sets", () => {
		expect(new Set(personEntityTypes())).toEqual(PERSON_ENTITY_TYPES);
		expect(namesWhere(actions, notWithheld)).toEqual(EMPLOYEE_EXPORT_ACTIONS);
		expect(namesWhere(pairs, notWithheld)).toEqual(EMPLOYEE_EXPORT_LEGACY_ACTIONS);
		expect(
			namesWhere(
				actions,
				({ entries }) => typeof entries !== "string" && entries.check === "custom-field",
			),
		).toEqual(CUSTOM_FIELD_VALUE_ACTIONS);
		expect(namesWhere(actions, (rule) => rule.employeeIdIsActor === true)).toEqual(
			ACTOR_IN_EMPLOYEE_ID_ACTIONS,
		);
	});

	it("derives the same actor prefixes, which show no entry", () => {
		expect(namesWhere(prefixes, (rule) => rule.employeeIdIsActor === true)).toEqual(
			new Set(["approval_chain.", "approval_policy."]),
		);
		expect(namesWhere(prefixes, notWithheld)).toEqual(new Set());
	});
});
