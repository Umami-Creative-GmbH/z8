/**
 * The evening exception (#2119, spec #2058): work from 20:00 to 22:00 is allowed while an org admin's
 * acknowledgement documents the conditions of § 28 MuSchG. This module decides whether one covers a
 * finding; `evening-exception-review.ts` records it, `evening-exception-endings.ts` what ends it.
 *
 * An acknowledgement covers the finding it was given for, by its input fingerprint, like every
 * statutory acknowledgement. A refusal or a provisional prohibition ends those recorded up to then,
 * and those for an application received up to and on its day (the one it decided on): evening work from
 * its recording on is not covered, until the ending is withdrawn. Evening work done before stays
 * documented. A later application may be acknowledged anew.
 *
 * Only evening findings have the kind (`night-work.ts`): no acknowledgement covers work after 22:00,
 * a work ban or the rest.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { employeeMaternityEveningEnding } from "@/db/schema";
import { compareInstants, instantFromDate, plainDateAt } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { StatutoryAcknowledgementKind } from "../acknowledgement-kinds";
import {
	listStatutoryAcknowledgements,
	type StatutoryAcknowledgementRecord,
} from "../acknowledgements";
import type { StatutoryFinding } from "../finding";
import { withoutBoundValues } from "./value-free-failure";
import { forbiddenWorkOf } from "./work-spans";

type Reader = Pick<DatabaseClient, "select">;

export const MATERNITY_EVENING_EXCEPTION =
	"maternity_evening_exception" satisfies StatutoryAcknowledgementKind;

/** A refusal or provisional prohibition, as coverage is judged by it. */
export interface EveningEnding {
	readonly id: string;
	readonly recordedAt: Date;
	/** In force until then; null: still in force. */
	readonly withdrawnAt: Date | null;
}

export interface EveningExceptionFacts {
	/** Newest first. */
	readonly acknowledgements: readonly StatutoryAcknowledgementRecord[];
	readonly endings: readonly EveningEnding[];
}

/** The day the authority received the complete application an acknowledgement names. */
export function applicationReceivedOnOf(
	record: Pick<StatutoryAcknowledgementRecord, "metadata">,
): string | null {
	const { applicationReceivedOn } = record.metadata;
	return typeof applicationReceivedOn === "string" ? applicationReceivedOn : null;
}

/**
 * Whether an ending is about an application received on `receivedOn`: only one received after the
 * organization-local day of its recording is another one, as on that day nothing tells them apart.
 */
function decidesOn(
	ending: Pick<EveningEnding, "recordedAt">,
	receivedOn: string | null,
	timezone: string,
): boolean {
	const day = plainDateAt(instantFromDate(ending.recordedAt), timezone).toString();
	return receivedOn === null || receivedOn <= day;
}

/**
 * Whether an ending takes an acknowledgement from a finding: it was in force during the work (one
 * withdrawn since too), and is about the acknowledgement. The same for one about to be recorded.
 */
export function isEndedBy(
	ending: EveningEnding,
	record: Pick<StatutoryAcknowledgementRecord, "acknowledgedAt" | "metadata">,
	finding: StatutoryFinding,
	timezone: string,
): boolean {
	const work = forbiddenWorkOf(finding);
	const inForce =
		compareInstants(instantFromDate(ending.recordedAt), work.end) < 0 &&
		(ending.withdrawnAt === null ||
			compareInstants(instantFromDate(ending.withdrawnAt), work.start) > 0);
	return (
		inForce &&
		(compareInstants(instantFromDate(record.acknowledgedAt), instantFromDate(ending.recordedAt)) <=
			0 ||
			decidesOn(ending, applicationReceivedOnOf(record), timezone))
	);
}

/** The acknowledgement that covers an evening finding; `ended`: one would, but for an ending. */
export function eveningExceptionOf(
	finding: StatutoryFinding,
	facts: EveningExceptionFacts | undefined,
	timezone: string,
): { readonly covering: StatutoryAcknowledgementRecord | null; readonly ended: boolean } {
	const matching = (facts?.acknowledgements ?? []).filter(
		(record) =>
			record.findingKind === finding.kind &&
			record.subjectKey === finding.subjectKey &&
			record.inputFingerprint === finding.inputFingerprint,
	);
	const covering = matching.find(
		(record) => !facts?.endings.some((ending) => isEndedBy(ending, record, finding, timezone)),
	);
	return { covering: covering ?? null, ended: !covering && matching.length > 0 };
}

/** Whether an evening exception may be acknowledged for a finding. */
export const isEveningExceptionFinding = (finding: StatutoryFinding) =>
	finding.acknowledgementKind === MATERNITY_EVENING_EXCEPTION;

/** The acknowledgements and endings of the employees. */
export async function loadEveningExceptionFacts(
	db: Reader,
	input: { readonly organizationId: string; readonly employeeIds: readonly string[] },
): Promise<Map<string, EveningExceptionFacts>> {
	const facts = new Map<
		string,
		{ acknowledgements: StatutoryAcknowledgementRecord[]; endings: EveningEnding[] }
	>();
	if (input.employeeIds.length === 0) return facts;
	// Sorted, so callers passing the same employees share one memoized read.
	const employeeIds = [...new Set(input.employeeIds)].sort();
	const of = (employeeId: string) => {
		const own = facts.get(employeeId) ?? { acknowledgements: [], endings: [] };
		facts.set(employeeId, own);
		return own;
	};
	await withoutBoundValues("loadEveningExceptionFacts", async () => {
		for (const record of await listStatutoryAcknowledgements(db, {
			organizationId: input.organizationId,
			employeeIds,
			kind: MATERNITY_EVENING_EXCEPTION,
		})) {
			of(record.employeeId).acknowledgements.push(record);
		}
		const endings = await db
			.select({
				id: employeeMaternityEveningEnding.id,
				employeeId: employeeMaternityEveningEnding.employeeId,
				recordedAt: employeeMaternityEveningEnding.createdAt,
				withdrawnAt: employeeMaternityEveningEnding.voidedAt,
			})
			.from(employeeMaternityEveningEnding)
			.where(
				and(
					eq(employeeMaternityEveningEnding.organizationId, input.organizationId),
					inArray(employeeMaternityEveningEnding.employeeId, employeeIds),
				),
			)
			.orderBy(asc(employeeMaternityEveningEnding.createdAt));
		for (const { employeeId, ...ending } of endings) of(employeeId).endings.push(ending);
	});
	return facts;
}

/**
 * Attaches the state of the evening findings' acknowledgements, judged beyond the fingerprint: an ended
 * one documents nothing, as a stale one. Other findings pass through.
 */
export async function withEveningExceptions(
	db: Reader,
	input: { readonly organizationId: string; readonly timezone: string },
	findings: readonly StatutoryFinding[],
): Promise<StatutoryFinding[]> {
	const facts = await loadEveningExceptionFacts(db, {
		organizationId: input.organizationId,
		employeeIds: findings.filter(isEveningExceptionFinding).map((finding) => finding.employeeId),
	});
	return findings.map((finding) => {
		if (!isEveningExceptionFinding(finding)) return finding;
		const own = facts.get(finding.employeeId);
		const { covering } = eveningExceptionOf(finding, own, input.timezone);
		const latest =
			covering ??
			own?.acknowledgements.find(
				(record) => record.findingKind === finding.kind && record.subjectKey === finding.subjectKey,
			);
		return {
			...finding,
			acknowledgement: {
				status: covering ? "current" : latest ? "stale" : "none",
				acknowledgedAt: latest?.acknowledgedAt ?? null,
				acknowledgedBy: latest?.acknowledgedBy ?? null,
				reason: latest?.reason ?? null,
			},
		};
	});
}
