/**
 * Read models and the one command behind the short-term surfaces (#1990): the Employee Detail
 * monitor card, the Berufsmäßigkeit verification in Settings → Contracts → Reviews & Conflicts,
 * and its audited acknowledgement.
 */
import { desc, and, asc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import {
	agriculturalDeclaration,
	employeeEmploymentPeriod,
	employee,
	employeeEmploymentHistory,
	employeeStatutoryOffset,
} from "@/db/schema";
import type { Instant, PlainDate } from "@/lib/datetime/temporal-core";
import { instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";
import {
	attachAcknowledgementStates,
	loadStatutoryAcknowledgementStates,
	statutoryAcknowledgementSubjectOf,
} from "../acknowledgements";
import { defineDocumentation } from "../documenting/define-documentation";
import type { StatutoryDocumentationRefusal } from "../documenting/refusals";
import { loadEmployeeInOrganization } from "../employee-scope";
import type { StatutoryFinding } from "../finding";
import { type DocumentedTotalEvidence, documentShownTotal } from "../minijob/documented-total";
import { acknowledgedTotalCentsOf, minijobAcknowledgementStatus } from "../minijob/minijob-months";
import {
	type RedactedStatutoryFinding,
	redactStatutoryFinding,
	type StatutoryAudience,
} from "../redaction";
import type { StatutoryReviewProjection } from "../review-projection";
import { evaluateShortTermEmployment, type ShortTermAllowance } from "./evaluate";
import { type BerufsmaessigkeitFigures, berufsmaessigkeitFiguresOf } from "./judge";
import type { ShortTermReader } from "./load-inputs";

export const BERUFSMAESSIGKEIT_FINDING_KIND = "short_term_berufsmaessigkeit_check";

/** A recorded prior-employer short-term period of one calendar year (org admins only). */
export interface ShortTermPriorEmployment {
	readonly id: string;
	readonly kind: "prior_short_term_work_days" | "prior_short_term_months";
	readonly calendarYear: number;
	readonly count: number;
	readonly sourceEmployer: string | null;
	readonly note: string;
	readonly createdAt: Date;
}

export interface ShortTermMonitor {
	readonly declarations?: readonly {
		periodId: string;
		effectiveFrom: string;
		eligible: boolean;
		establishmentNumber: string;
	}[];
	readonly declarationPeriods?: readonly { id: string; startDate: string | null }[];
	readonly employeeId: string;
	readonly year: number;
	readonly audience: StatutoryAudience;
	/** Whether the employee has confirmed short-term terms in the year. */
	readonly applies: boolean;
	/** Wage-free allowance; null when it does not apply or no baseline covers the year. */
	readonly allowance: ShortTermAllowance | null;
	/**
	 * The allowance finding and, for org admins only, the Berufsmäßigkeit prompts with their
	 * acknowledgement state. Restricted readers never get earnings findings, not even their tier.
	 */
	readonly findings: readonly (StatutoryFinding | RedactedStatutoryFinding)[];
	/** Prior-employer entries of the year; null for restricted readers. */
	readonly priorEmployment: readonly ShortTermPriorEmployment[] | null;
}

/**
 * Attaches each Berufsmäßigkeit prompt's acknowledgement state, by fingerprint and documented
 * total as for Minijob months (`minijobAcknowledgementStatus`): an acknowledgement matching the
 * fingerprint stays current only while the month's total is at most one material step above the
 * total it documented, so a clock-in without a shift that keeps running makes it stale.
 */
async function attachBerufsmaessigkeitStates(
	db: ShortTermReader,
	organizationId: string,
	findings: readonly StatutoryFinding[],
): Promise<StatutoryFinding[]> {
	const subjectOf = (finding: StatutoryFinding) =>
		finding.kind === BERUFSMAESSIGKEIT_FINDING_KIND
			? statutoryAcknowledgementSubjectOf(finding)
			: null;
	const states = await loadStatutoryAcknowledgementStates(db, {
		organizationId,
		subjects: findings.flatMap((finding) => {
			const subject = subjectOf(finding);
			return subject ? [{ ...subject, inputFingerprint: finding.inputFingerprint }] : [];
		}),
	});
	return findings.map((finding) => {
		const subject = subjectOf(finding);
		if (!subject) return finding;
		const state = states.get(subject);
		return {
			...finding,
			acknowledgement: {
				status: minijobAcknowledgementStatus(berufsmaessigkeitFiguresOf(finding), {
					status: state.status,
					acknowledgedTotalCents: state.latest
						? acknowledgedTotalCentsOf(state.latest.metadata)
						: null,
				}),
				acknowledgedAt: state.latest?.acknowledgedAt ?? null,
				acknowledgedBy: state.latest?.acknowledgedBy ?? null,
				reason: state.latest?.reason ?? null,
			},
		};
	});
}

async function evaluateYearWithAcknowledgements(
	db: ShortTermReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly employeeIds: readonly string[];
		readonly years: readonly number[];
		readonly now: Instant;
		readonly allowanceScopeDates?: readonly string[];
	},
) {
	const evaluations = await evaluateShortTermEmployment(db, input);
	const findings = await attachAcknowledgementStates(
		db,
		input.organizationId,
		await attachBerufsmaessigkeitStates(
			db,
			input.organizationId,
			evaluations.flatMap((evaluation) => evaluation.findings),
		),
	);
	return { evaluations, findings };
}

export async function loadShortTermMonitor(
	db: ShortTermReader,
	input: {
		readonly organizationId: string;
		readonly employeeId: string;
		readonly timezone: string;
		readonly year: number;
		readonly now: Instant;
		readonly audience: StatutoryAudience;
	},
): Promise<ShortTermMonitor> {
	await loadEmployeeInOrganization(db, input);
	const { evaluations, findings } = await evaluateYearWithAcknowledgements(db, {
		organizationId: input.organizationId,
		timezone: input.timezone,
		employeeIds: [input.employeeId],
		years: [input.year],
		now: input.now,
	});
	const evaluation = evaluations[0];
	const visible =
		input.audience === "full"
			? findings
			: findings
					.filter((finding) => !finding.earningsDerived)
					.map((finding) => redactStatutoryFinding(finding, "restricted"));

	const declarationPeriods =
		input.audience === "full"
			? await db
					.select({
						id: employeeEmploymentPeriod.id,
						startedAt: employeeEmploymentPeriod.startedAt,
					})
					.from(employeeEmploymentPeriod)
					.where(
						and(
							eq(employeeEmploymentPeriod.organizationId, input.organizationId),
							eq(employeeEmploymentPeriod.employeeId, input.employeeId),
							eq(employeeEmploymentPeriod.engagementKind, "employee"),
						),
					)
					.orderBy(asc(employeeEmploymentPeriod.startedAt))
			: [];
	const declarations =
		input.audience === "full"
			? await db
					.select({
						periodId: agriculturalDeclaration.periodId,
						effectiveFrom: agriculturalDeclaration.effectiveFrom,
						establishmentNumber: agriculturalDeclaration.establishmentNumber,
						eligible: agriculturalDeclaration.eligible,
					})
					.from(agriculturalDeclaration)
					.where(
						and(
							eq(agriculturalDeclaration.organizationId, input.organizationId),
							eq(agriculturalDeclaration.employeeId, input.employeeId),
						),
					)
					.orderBy(
						agriculturalDeclaration.periodId,
						agriculturalDeclaration.effectiveFrom,
						desc(agriculturalDeclaration.id),
					)
			: [];
	let priorEmployment: ShortTermPriorEmployment[] | null = null;
	if (input.audience === "full") {
		const rows = await db
			.select()
			.from(employeeStatutoryOffset)
			.where(
				and(
					eq(employeeStatutoryOffset.organizationId, input.organizationId),
					eq(employeeStatutoryOffset.employeeId, input.employeeId),
					inArray(employeeStatutoryOffset.offsetKind, [
						"prior_short_term_work_days",
						"prior_short_term_months",
					]),
					isNull(employeeStatutoryOffset.voidedAt),
					eq(employeeStatutoryOffset.validFromDate, `${input.year}-01-01`),
				),
			)
			.orderBy(asc(employeeStatutoryOffset.createdAt));
		priorEmployment = rows.map((row) => ({
			id: row.id,
			kind: row.offsetKind as ShortTermPriorEmployment["kind"],
			calendarYear: input.year,
			count: row.countValue ?? 0,
			sourceEmployer: row.sourceEmployer,
			note: row.note,
			createdAt: row.createdAt,
		}));
	}

	return {
		employeeId: input.employeeId,
		year: input.year,
		audience: input.audience,
		applies: evaluation !== undefined,
		allowance: evaluation?.allowance ?? null,
		findings: visible,
		declarations: declarations.filter(
			(row, index) =>
				row.periodId !== declarations[index - 1]?.periodId ||
				row.effectiveFrom !== declarations[index - 1]?.effectiveFrom,
		),
		declarationPeriods: declarationPeriods.map((p) => ({
			id: p.id,
			startDate: p.startedAt
				? plainDateAt(instantFromDate(p.startedAt), input.timezone).toString()
				: null,
		})),
		priorEmployment,
	};
}

export type ShortTermAcknowledgementRefusal = Extract<
	StatutoryDocumentationRefusal,
	"statutory_finding_not_found" | "statutory_finding_changed"
>;

/** One month's Berufsmäßigkeit prompt of one employee, as the admin was shown it. */
export interface ShortTermBerufsmaessigkeitTarget {
	readonly employeeId: string;
	/** `YYYY-MM`. */
	readonly month: string;
}

/** Judges the month's Berufsmäßigkeit prompt again, within its calendar year. */
export const shortTermBerufsmaessigkeitReviewProjection: StatutoryReviewProjection<
	ShortTermBerufsmaessigkeitTarget,
	{ readonly finding: StatutoryFinding }
> = {
	reviewDomain: "short_term",
	async rejudge(ctx, target) {
		const evaluations = await evaluateShortTermEmployment(ctx.db, {
			organizationId: ctx.organizationId,
			timezone: await ctx.timezone(),
			employeeIds: [target.employeeId],
			years: [Number(target.month.slice(0, 4))],
			now: ctx.now,
		});
		const finding = evaluations
			.flatMap((evaluation) => evaluation.findings)
			.find(
				(candidate) =>
					candidate.kind === BERUFSMAESSIGKEIT_FINDING_KIND &&
					candidate.subjectKey === target.month,
			);
		return finding ? { finding } : null;
	},
};

/**
 * Records an org admin's Berufsmäßigkeit verification of a month through the documenting command
 * (`documenting/`): the prompt is judged again, and the admin documents exactly the total they were
 * shown, within one material step of the month's total now (`documented-total.ts`). The
 * acknowledgement goes stale when the month's work, shifts, wages or cap change, or its total rises
 * more than a step above the documented one. The caller authorizes (org admin).
 */
export const acknowledgeShortTermBerufsmaessigkeit = defineDocumentation({
	acknowledgementKind: "short_term_berufsmaessigkeit_verified",
	projection: shortTermBerufsmaessigkeitReviewProjection,
	fields: { findingNotFound: "month", findingChanged: "month" },
	prepare: (_ctx, { finding }, evidence: DocumentedTotalEvidence) =>
		documentShownTotal(berufsmaessigkeitFiguresOf(finding), evidence, {
			amountsCents: finding.adminDetail?.amountsCents ?? {},
		}),
});

/** A Berufsmäßigkeit prompt as Reviews & Conflicts shows it, with the figures the monitor judged. */
export interface ShortTermBerufsmaessigkeitDetail extends BerufsmaessigkeitFigures {
	readonly type: "short_term_berufsmaessigkeit";
	/** The latest verification's reason, whether or not it still documents the month. */
	readonly documentedReason: string | null;
}

export function shortTermBerufsmaessigkeitDetail(
	finding: StatutoryFinding,
): ShortTermBerufsmaessigkeitDetail {
	return {
		type: "short_term_berufsmaessigkeit",
		...berufsmaessigkeitFiguresOf(finding),
		documentedReason: finding.acknowledgement?.reason ?? null,
	};
}

/**
 * Every short-term finding of the review list's years, the previous, the current and the next
 * calendar year around `today`, with acknowledgement states: the Berufsmäßigkeit prompts and the
 * allowance findings. The statutory review inbox reads both from this one evaluation; its years
 * cover every day of the planning horizon.
 */
export async function evaluateShortTermReviewYears(
	db: ShortTermReader,
	input: {
		readonly organizationId: string;
		readonly timezone: string;
		readonly today: PlainDate;
		readonly now: Instant;
		/**
		 * The days the allowance findings are judged for, as Scheduling judges a window: only
		 * employees short-term on one of them, governed by them. Prompts are judged regardless.
		 */
		readonly allowanceScopeDates?: readonly string[];
	},
): Promise<StatutoryFinding[]> {
	const year = input.today.year;
	// Next year too: the monitor card shows it once it is planned (a fixed term across the year end,
	// next January's rota), and this inbox is where its prompts are documented.
	const years = [year - 1, year, year + 1];
	const rows = await db
		.select({ employeeId: employeeEmploymentHistory.employeeId })
		.from(employeeEmploymentHistory)
		.innerJoin(
			employee,
			and(
				eq(employee.id, employeeEmploymentHistory.employeeId),
				eq(employee.organizationId, input.organizationId),
			),
		)
		.where(
			and(
				eq(employeeEmploymentHistory.organizationId, input.organizationId),
				eq(employeeEmploymentHistory.reviewState, "confirmed"),
				eq(employeeEmploymentHistory.employmentProfile, "short_term"),
				lt(employeeEmploymentHistory.validFromDate, `${year + 2}-01-01`),
				or(
					isNull(employeeEmploymentHistory.validUntilDate),
					gt(employeeEmploymentHistory.validUntilDate, `${year - 1}-01-01`),
				),
			),
		);
	if (rows.length === 0) return [];
	const { findings } = await evaluateYearWithAcknowledgements(db, {
		organizationId: input.organizationId,
		timezone: input.timezone,
		employeeIds: [...new Set(rows.map((row) => row.employeeId))],
		years,
		now: input.now,
		allowanceScopeDates: input.allowanceScopeDates,
	});
	return findings;
}
