/**
 * Statutory sector exceptions for JArbSchG findings (#1993), org admins only: night findings within
 * the § 14 Abs. 2, 3 hours for the minor's age, Saturday, Sunday and holiday findings, and shift
 * spans of up to 11 h (§ 12), of employees under 18; and documenting one. The admin acknowledges
 * what they were shown: the finding is judged again and refused when its fingerprint no longer
 * matches. The Youth & Apprentice review list (`review-list.ts`) lists them.
 */
import { parsePlainDate } from "@/lib/datetime/temporal-core";
import {
	defineDocumentation,
	documentFreeText,
	type FreeTextEvidence,
} from "../documenting/define-documentation";
import {
	type DocumentationRefusalCode,
	refuseDocumentation,
	type StatutoryDocumentationRefusal,
} from "../documenting/refusals";
import type { StatutoryFinding, StatutoryQuantity } from "../finding";
import type { StatutoryReviewProjection } from "../review-projection";
import { evaluateStatutoryFindings } from "../scheduling/evaluate";
import { jarbschgScheduleContributor } from "./jarbschg-contributor";
import type { JarbschgRule } from "./jarbschg-rules";
import { isSection14Permission, type Section14Permission } from "./section-14-permissions";

export const jarbschgSectorExceptionKinds = [
	"jarbschg_night_work",
	"jarbschg_saturday_work",
	"jarbschg_sunday_work",
	"jarbschg_holiday_work",
	// A shift span of up to 11 h (§ 12 JArbSchG); a longer one cannot be acknowledged.
	"jarbschg_shift_span",
] as const satisfies readonly JarbschgRule[];
export type JarbschgSectorExceptionKind = (typeof jarbschgSectorExceptionKinds)[number];

export type YouthSectorExceptionRefusal =
	| Extract<
			StatutoryDocumentationRefusal,
			"statutory_finding_not_found" | "statutory_finding_changed"
	  >
	| Extract<DocumentationRefusalCode, "jarbschg_section_14_permission">;

const isSectorExceptionKind = (kind: string): kind is JarbschgSectorExceptionKind =>
	(jarbschgSectorExceptionKinds as readonly string[]).includes(kind);

type YouthSectorExceptionFinding = StatutoryFinding<JarbschgSectorExceptionKind>;

/** Whether a JArbSchG finding is a sector exception an org admin can document. */
export function isYouthSectorExceptionFinding(
	finding: StatutoryFinding,
): finding is YouthSectorExceptionFinding {
	return (
		finding.acknowledgementKind === "jarbschg_sector_exception" &&
		isSectorExceptionKind(finding.kind)
	);
}

/** One sector-exception finding, as the admin was shown it. */
export interface YouthSectorExceptionTarget {
	readonly employeeId: string;
	readonly findingKind: JarbschgSectorExceptionKind;
	readonly subjectKey: string;
	/** The finding's local day, `YYYY-MM-DD`: it is judged again on that day alone. */
	readonly periodStart: string;
}

export function youthSectorExceptionTargetOf(
	finding: YouthSectorExceptionFinding,
): YouthSectorExceptionTarget {
	return {
		employeeId: finding.employeeId,
		findingKind: finding.kind,
		subjectKey: finding.subjectKey,
		periodStart: finding.periodStart,
	};
}

/** A sector exception as Reviews & Conflicts shows it. */
export interface YouthSectorExceptionDetail {
	readonly type: "jarbschg_sector_exception";
	/** What the acknowledgement form submits. */
	readonly target: YouthSectorExceptionTarget;
	/** The minutes at night, or of the shift span. */
	readonly used: StatutoryQuantity | null;
}

export function youthSectorExceptionDetail(
	finding: YouthSectorExceptionFinding,
): YouthSectorExceptionDetail {
	return {
		type: "jarbschg_sector_exception",
		target: youthSectorExceptionTargetOf(finding),
		used: finding.summary.used ?? null,
	};
}

/** Judges one sector-exception finding again, on its day. */
export const youthSectorExceptionReviewProjection: StatutoryReviewProjection<
	YouthSectorExceptionTarget,
	{ readonly finding: StatutoryFinding }
> = {
	reviewDomain: "youth_apprentice",
	async rejudge(ctx, target) {
		const day = parsePlainDate(target.periodStart);
		const findings = await evaluateStatutoryFindings(
			ctx.db,
			{
				organizationId: ctx.organizationId,
				timezone: await ctx.timezone(),
				now: ctx.now,
				employeeIds: [target.employeeId],
				window: { start: day.toString(), endExclusive: day.add({ days: 1 }).toString() },
			},
			[jarbschgScheduleContributor],
		);
		const finding = findings.find(
			(candidate) =>
				isYouthSectorExceptionFinding(candidate) &&
				candidate.employeeId === target.employeeId &&
				candidate.kind === target.findingKind &&
				candidate.subjectKey === target.subjectKey,
		);
		return finding ? { finding } : null;
	},
};

/**
 * The admin's reason and legal note, and for night work the permission of § 14 JArbSchG it rests on
 * (#2221). Other work names none: Saturday, Sunday, holiday work and shift spans rest on §§ 12,
 * 16–18.
 */
export interface YouthSectorExceptionEvidence extends FreeTextEvidence {
	readonly section14Permission?: Section14Permission | null;
}

/**
 * Documents one sector-exception finding as an org admin, with a reason (`documenting/`); a
 * night-work exception records the § 14 permission named, and another permission is another
 * acknowledgement.
 */
export const acknowledgeYouthSectorException = defineDocumentation({
	acknowledgementKind: "jarbschg_sector_exception",
	projection: youthSectorExceptionReviewProjection,
	checkRequest(target: YouthSectorExceptionTarget, evidence: YouthSectorExceptionEvidence) {
		const permission = evidence.section14Permission ?? null;
		if (target.findingKind === "jarbschg_night_work" && !isSection14Permission(permission)) {
			throw refuseDocumentation(
				"jarbschg_section_14_permission" satisfies YouthSectorExceptionRefusal,
				"Name the permission of § 14 JArbSchG the night work rests on",
				"section14Permission",
			);
		}
		if (target.findingKind !== "jarbschg_night_work" && permission !== null) {
			throw refuseDocumentation(
				"jarbschg_section_14_permission" satisfies YouthSectorExceptionRefusal,
				"Only night work rests on a permission of § 14 JArbSchG",
				"section14Permission",
			);
		}
	},
	prepare(_ctx, _evaluation, evidence: YouthSectorExceptionEvidence) {
		const permission = evidence.section14Permission ?? null;
		return permission
			? { ...documentFreeText(evidence, { section14Permission: permission }), revision: permission }
			: documentFreeText(evidence);
	},
});
