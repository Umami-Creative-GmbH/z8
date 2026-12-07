/** The disclosure inventory: every declaration as the one Markdown file a privacy reviewer reads. */

import { auditDeclarations } from "./index";
import type { AuditRule } from "./types";

const CHECKS = {
	"personnel-file-document": "the employee sees the `employee_document` it names, if any",
	"custom-field": "the employee sees the custom field",
	"kiosk-fob-end": "the fob did not end because a colleague registered the card",
} as const;

const code = (text: string) => `\`${text}\``;

function table(header: string[], rows: string[][]): string {
	const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
	return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

function actionRow(entityType: string, action: string, rule: AuditRule): string[] {
	const { entries, actionsOnOthers } = rule;
	return [
		entityType,
		action,
		typeof entries === "string" ? entries : "checked",
		typeof entries === "string" ? "" : `only if ${CHECKS[entries.check]}`,
		actionsOnOthers === "include"
			? "both exports"
			: `admin export; ${actionsOnOthers.exports} export only if ${CHECKS[actionsOnOthers.check]}`,
		rule.forward,
		rule.employeeIdIsActor ? "actor" : "",
	];
}

export function renderDisclosureInventory(): string {
	const { actions, pairs, prefixes, entityTypes } = auditDeclarations;
	const rows = [
		...[...actions].map(([action, rule]) => actionRow("any", code(action), rule)),
		...[...pairs].map(([pair, rule]) => {
			const [entityType = "", action = ""] = pair.split(":");
			return actionRow(code(entityType), code(action), rule);
		}),
		...[...prefixes].map(([prefix, rule]) => actionRow("any", code(`${prefix}*`), rule)),
	].toSorted(([, left = ""], [, right = ""]) => (left < right ? -1 : left > right ? 1 : 0));
	const actionTable = (entries: string) =>
		table(
			[
				"Entity type",
				"Action",
				"Entries",
				"Condition",
				"Actions on others",
				"Forward",
				"`employee_id`",
			],
			rows.filter((row) => row[2] === entries),
		);
	const entityRows = [...entityTypes]
		.toSorted(([left], [right]) => (left < right ? -1 : 1))
		.map(([entityType, rule]) => [
			code(entityType),
			rule.entityIdNames,
			[
				rule.actionsOnOthers && "never among actions on others, in either export",
				rule.entries && `entries only if ${CHECKS[rule.entries.check]}`,
				rule.employeeIdForbidden && "never carries an `employee_id`",
				rule.forward && "never forwarded",
			]
				.filter(Boolean)
				.join("; "),
		]);

	return `# Audit log disclosure inventory

Generated from the declarations in this directory; do not edit. To update it, run in \`apps/webapp\`:
\`pnpm exec vitest run --project unit src/lib/audit/rules -u\`

- **Entries**: whether the export an employee requests shows the full entry about them. The admin
  export holds every entry about the employee.
- **Actions on others**: where the action's name appears when the exported employee performed it on
  someone else, whose identity stays protected.
- **Forward**: whether the entry may go to the external audit service. Entries written by a raw insert
  never do, whatever is listed here.
- **\`employee_id\`**: \`actor\` where the row stores who acted, not whom it is about.
- An action not listed here is withheld from the employee export's entries and included in actions
  on others. Entity type rules apply before any action rule, to unlisted actions too.

## Entity types

${table(["Entity type", "`entity_id` names", "Rule"], entityRows)}

## Shown

${actionTable("shown")}

## Shown after a check

${actionTable("checked")}

## Withheld

${actionTable("withheld")}
`;
}
