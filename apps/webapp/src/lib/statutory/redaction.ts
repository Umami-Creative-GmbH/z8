/**
 * Wage-isolation boundary for statutory data (A1, #1988). Only org admins and owners (`full`)
 * see EUR amounts, hourly wages, external earnings, EUR baselines and acknowledgement reasons.
 * Everyone else (`restricted`: scoped managers, planners, the employee, anyone without settings
 * access) gets the wage-free summary. Redact before data leaves the server for any loader,
 * Scheduling or Staffing payload, or UI. Restricted readers never get the input fingerprint: it
 * hashes wages and EUR amounts, and a low-entropy wage could be confirmed by guessing.
 */
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import {
	loadSettingsAccessFacts,
	meetsSettingsAccess,
	type SettingsAccess,
	settingsAccessOf,
} from "@/lib/organization-action/settings-access";
import type { StatutoryFinding, StatutoryFindingSummary, StatutoryQuantity } from "./finding";
import { isMoneyThreshold } from "./threshold-catalog";
import type { StatutoryThresholdRow } from "./thresholds";

export type StatutoryAudience = "full" | "restricted";

/** A finding as a restricted audience receives it. */
export type RedactedStatutoryFinding<Kind extends string = string> = Omit<
	StatutoryFinding<Kind>,
	"adminDetail" | "inputFingerprint"
> & { readonly adminDetail: null; readonly inputFingerprint: null };

export function statutoryAudienceOf(settingsAccess: SettingsAccess | null): StatutoryAudience {
	return meetsSettingsAccess(settingsAccess, "orgAdmin") ? "full" : "restricted";
}

/** The audience of `userId` in `organizationId`, by the shared settings-access rule. */
export async function loadStatutoryAudience(
	db: Pick<DatabaseClient, "select">,
	input: { readonly organizationId: string; readonly userId: string },
): Promise<StatutoryAudience> {
	return statutoryAudienceOf(settingsAccessOf(await loadSettingsAccessFacts(db, input)));
}

const SAFE_UNITS: ReadonlySet<StatutoryQuantity["unit"]> = new Set([
	"minutes",
	"days",
	"weeks",
	"months",
	"calls",
]);

function safeQuantity(quantity: StatutoryQuantity | undefined): StatutoryQuantity | undefined {
	return quantity && SAFE_UNITS.has(quantity.unit)
		? { unit: quantity.unit, value: quantity.value }
		: undefined;
}

/** Whether a finding measures earnings, so restricted readers may see its tier only. */
export function isEarningsDerivedFinding(
	finding: Pick<StatutoryFinding, "domain" | "earningsDerived">,
): boolean {
	return finding.earningsDerived === true || finding.domain === "minijob";
}

/**
 * The summary a restricted reader may see. Keeps only the documented wage-free fields, even if a
 * monitor misplaced data, and only the tier of an earnings-derived finding: its percentage or any
 * quantity derived from a public EUR cap would reveal earnings.
 */
export function restrictedSummary(
	finding: Pick<StatutoryFinding, "domain" | "earningsDerived" | "summary">,
): StatutoryFindingSummary {
	const { summary } = finding;
	if (isEarningsDerivedFinding(finding)) {
		return summary.tier !== undefined ? { tier: summary.tier } : {};
	}
	const safe: {
		-readonly [K in keyof StatutoryFindingSummary]: StatutoryFindingSummary[K];
	} = {};
	if (summary.tier !== undefined) safe.tier = summary.tier;
	if (summary.usedPercent !== undefined) safe.usedPercent = summary.usedPercent;
	const used = safeQuantity(summary.used);
	if (used) safe.used = used;
	const limit = safeQuantity(summary.limit);
	if (limit) safe.limit = limit;
	const remaining = safeQuantity(summary.remaining);
	if (remaining) safe.remaining = remaining;
	if (summary.limitDirection === "floor" || summary.limitDirection === "ceiling") {
		safe.limitDirection = summary.limitDirection;
	}
	return safe;
}

export function redactStatutoryFinding<F extends StatutoryFinding>(
	finding: F,
	audience: StatutoryAudience,
): F | RedactedStatutoryFinding<F["kind"]> {
	if (audience === "full") return finding;
	// Fail closed: maternity protection reaches restricted readers only as a neutral work
	// restriction (`toStatutoryComplianceFinding`), never with its kind, reference or subject (#2115).
	if (finding.domain === "maternity_protection") {
		throw new Error("Maternity protection findings are projected, not redacted");
	}
	const { acknowledgement, ...rest } = finding;
	// The covered span pins down exam or lesson times from the employee's statutory context.
	const withoutSpan: { coveredSpan?: unknown; stableDepth?: unknown } = rest;
	delete withoutSpan.coveredSpan;
	// Server-only: it names running work periods.
	delete withoutSpan.stableDepth;
	return {
		...rest,
		summary: restrictedSummary(finding),
		adminDetail: null,
		inputFingerprint: null,
		...(acknowledgement
			? {
					acknowledgement: {
						status: acknowledgement.status,
						acknowledgedAt: acknowledgement.acknowledgedAt,
					},
				}
			: {}),
	};
}

export function redactStatutoryFindings<F extends StatutoryFinding>(
	findings: readonly F[],
	audience: StatutoryAudience,
): (F | RedactedStatutoryFinding<F["kind"]>)[] {
	return findings.map((finding) => redactStatutoryFinding(finding, audience));
}

/** Drops EUR baselines (e.g. the Minijob cap) for restricted audiences. */
export function redactStatutoryThresholds(
	rows: readonly StatutoryThresholdRow[],
	audience: StatutoryAudience,
): StatutoryThresholdRow[] {
	return audience === "full" ? [...rows] : rows.filter((row) => !isMoneyThreshold(row.key));
}
