/**
 * Statutory sector exceptions for JArbSchG findings (#1993), org admins only: the open night
 * findings within the § 14 Abs. 2, 3 hours for the minor's age, Saturday, Sunday and holiday
 * findings, and shift spans of up to 11 h (§ 12), of employees
 * under 18 around today, and the action that
 * acknowledges one. The admin acknowledges what they were shown: the action re-evaluates the
 * finding and refuses when its fingerprint no longer matches. The unified Reviews inbox (#1994)
 * lists it under Youth & Apprentice.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import { type Instant, parsePlainDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { onCurrentRoster } from "@/lib/employee-lifecycle/current-roster";
import { birthdayCalendarDate } from "@/lib/organization/employee-birthday";
import { attachAcknowledgementStates } from "../acknowledgements";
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
import type { StatutoryFinding, StatutoryQuantity, StatutorySeverity } from "../finding";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import type { StatutoryReviewProjection } from "../review-projection";
import {
	STATUTORY_MONITOR_LOOKAHEAD_DAYS,
	STATUTORY_MONITOR_LOOKBACK_DAYS,
	statutoryReviewWindow,
} from "../review-window";
import { isMinorOn } from "./age";
import { jarbschgScheduleContributor } from "./jarbschg-contributor";
import type { JarbschgRule } from "./jarbschg-rules";
import { isSection14Permission, type Section14Permission } from "./section-14-permissions";

type Reader = Pick<DatabaseClient, "select" | "query">;

/**
 * Listed from a week before today through the planning horizon (`statutoryReviewWindow`): the
 * statutory review inbox reads its sector exceptions over the same days.
 */
export const SECTOR_EXCEPTION_LOOKBACK_DAYS = STATUTORY_MONITOR_LOOKBACK_DAYS;
export const SECTOR_EXCEPTION_LOOKAHEAD_DAYS = STATUTORY_MONITOR_LOOKAHEAD_DAYS;

export const jarbschgSectorExceptionKinds = [
	"jarbschg_night_work",
	"jarbschg_saturday_work",
	"jarbschg_sunday_work",
	"jarbschg_holiday_work",
	// A shift span of up to 11 h (§ 12 JArbSchG); a longer one cannot be acknowledged.
	"jarbschg_shift_span",
] as const satisfies readonly JarbschgRule[];
export type JarbschgSectorExceptionKind = (typeof jarbschgSectorExceptionKinds)[number];

/**
 * A sector-exception finding for org admins: open (unacknowledged or stale), or documented by a
 * current acknowledgement when listed with `includeAcknowledged`.
 */
export interface OpenYouthSectorException {
	readonly findingId: string;
	readonly employeeId: string;
	readonly employeeName: string;
	readonly findingKind: JarbschgSectorExceptionKind;
	readonly subjectKey: string;
	/** Local day the finding is dated to, `YYYY-MM-DD`. */
	readonly periodStart: string;
	/** The day after `periodStart` (exclusive end). */
	readonly periodEnd: string;
	readonly severity: StatutorySeverity;
	readonly legalReference: string;
	readonly used: StatutoryQuantity | null;
	readonly acknowledgementStatus: "none" | "current" | "stale";
	/** What the admin acknowledges; passed back as the expected precondition. */
	readonly inputFingerprint: string;
}

export type YouthSectorExceptionRefusal =
	| Extract<
			StatutoryDocumentationRefusal,
			"statutory_finding_not_found" | "statutory_finding_changed"
	  >
	| Extract<DocumentationRefusalCode, "jarbschg_section_14_permission">;

const isSectorExceptionKind = (kind: string): kind is JarbschgSectorExceptionKind =>
	(jarbschgSectorExceptionKinds as readonly string[]).includes(kind);

/** Whether a JArbSchG finding is a sector exception an org admin can document. */
export function isYouthSectorExceptionFinding(
	finding: StatutoryFinding,
): finding is StatutoryFinding & { readonly kind: JarbschgSectorExceptionKind } {
	return (
		finding.acknowledgementKind === "jarbschg_sector_exception" &&
		isSectorExceptionKind(finding.kind)
	);
}

function nameOf(row: {
	firstName: string | null;
	lastName: string | null;
	userName: string | null;
	employeeNumber: string | null;
	employeeId: string;
}): string {
	const full = [row.firstName, row.lastName].filter(Boolean).join(" ").trim();
	return full || row.userName || row.employeeNumber || row.employeeId;
}

async function evaluateSectorFindings(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly now: Instant;
		readonly employeeIds: readonly string[];
		readonly window: { readonly start: string; readonly endExclusive: string };
	},
): Promise<StatutoryFinding[]> {
	if (input.employeeIds.length === 0) return [];
	const findings = await jarbschgScheduleContributor.evaluate({
		db,
		organizationId: input.organizationId,
		timezone: input.timezone,
		window: input.window,
		employeeIds: input.employeeIds,
		proposedShifts: [],
		replacesShiftId: null,
		preferences: await loadOrganizationStatutoryPreferences(db, input.organizationId),
		now: input.now,
	});
	return attachAcknowledgementStates(
		db,
		input.organizationId,
		findings.filter((finding) => finding.acknowledgementKind === "jarbschg_sector_exception"),
	);
}

/**
 * Open sector-exception findings of the organization's employees under 18, oldest day first; with
 * `includeAcknowledged` also those a current acknowledgement documents (Reviews & Conflicts'
 * "Show resolved").
 */
export async function listOpenYouthSectorExceptions(
	db: Reader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly now: Instant;
		readonly includeAcknowledged?: boolean;
	},
): Promise<OpenYouthSectorException[]> {
	const window = statutoryReviewWindow(plainDateAt(input.now, input.timezone));
	const windowStart = parsePlainDate(window.start);
	const people = await db
		.select({
			employeeId: employee.id,
			birthday: employee.birthday,
			firstName: user.firstName,
			lastName: user.lastName,
			userName: user.name,
			employeeNumber: employee.employeeNumber,
		})
		.from(employee)
		.leftJoin(user, eq(user.id, employee.userId))
		.where(
			and(onCurrentRoster(input.organizationId, employee, input.now), isNotNull(employee.birthday)),
		);
	// Under 18 on the window's first day is under 18 somewhere in it.
	const minors = people.filter(
		(person) =>
			person.birthday !== null && isMinorOn(birthdayCalendarDate(person.birthday), windowStart),
	);
	const names = new Map(minors.map((person) => [person.employeeId, nameOf(person)]));
	const findings = await evaluateSectorFindings(db, {
		...input,
		employeeIds: minors.map((person) => person.employeeId),
		window,
	});

	const open: OpenYouthSectorException[] = [];
	for (const finding of findings) {
		const status = finding.acknowledgement?.status ?? "none";
		if (!isYouthSectorExceptionFinding(finding)) continue;
		if (status === "current" && !input.includeAcknowledged) continue;
		open.push({
			findingId: finding.id,
			employeeId: finding.employeeId,
			employeeName: names.get(finding.employeeId) ?? finding.employeeId,
			findingKind: finding.kind,
			subjectKey: finding.subjectKey,
			periodStart: finding.periodStart,
			periodEnd: finding.periodEnd,
			severity: finding.severity,
			legalReference: finding.legalReference,
			used: finding.summary.used ?? null,
			acknowledgementStatus: status,
			inputFingerprint: finding.inputFingerprint,
		});
	}
	return open.sort(
		(left, right) =>
			left.periodStart.localeCompare(right.periodStart) ||
			left.employeeName.localeCompare(right.employeeName) ||
			left.findingId.localeCompare(right.findingId),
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

/** Judges one sector-exception finding again, on its day. */
export const youthSectorExceptionReviewProjection: StatutoryReviewProjection<
	YouthSectorExceptionTarget,
	{ readonly finding: StatutoryFinding }
> = {
	reviewDomain: "youth_apprentice",
	async rejudge(ctx, target) {
		const day = parsePlainDate(target.periodStart);
		const findings = await evaluateSectorFindings(ctx.db, {
			organizationId: ctx.organizationId,
			timezone: await ctx.timezone(),
			now: ctx.now,
			employeeIds: [target.employeeId],
			window: { start: day.toString(), endExclusive: day.add({ days: 1 }).toString() },
		});
		const finding = findings.find(
			(candidate) =>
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
