/**
 * Willingness events (#2116, spec #2058): the employee's declarations that she is willing to work
 * in a waivable work-ban period, and her revocations. Append-only, with the effective instant, when
 * and by whom it was recorded, and whether she declared it in Z8 or an org admin attested it.
 * Callers authorize: she writes and reads her own (`member`), org admins attest (`orgAdmin`).
 *
 * What she enters herself takes effect at once. An org admin may attest an effective time in the
 * organization's timezone: any for a declaration (she may have declared it on paper before), now or
 * later for a revocation, which has effect for the future only. Willingness belongs to one record:
 * a corrected period (a void and a new record) needs a new declaration.
 *
 * Every write goes through `record-write.ts`, like the records: whoever publishes meanwhile finishes
 * first, and the event is judged after it.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { employeeMaternityProtection, employeeMaternityWillingnessEvent } from "@/db/schema";
import { AuditAction } from "@/lib/audit-logger";
import { resolveManualWallClock } from "@/lib/datetime/temporal-boundaries";
import {
	compareInstants,
	dateFromInstant,
	type Instant,
	instantFromDate,
	laterInstant,
	systemClock,
} from "@/lib/datetime/temporal-core";
import { NotFoundError, ValidationError } from "@/lib/effect/errors";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import type {
	MaternityWillingnessEventKind,
	MaternityWillingnessProvenance,
} from "./protection-record-kinds";
import { auditEntry, inRecordWriteTransaction } from "./record-write";
import { withoutBoundValues } from "./value-free-failure";
import {
	type WillingnessEvent,
	type WillingSpan,
	willingSpans,
	willingSpansWithin,
} from "./willingness";
import { periodSpan } from "./work-ban";

type Reader = Pick<DatabaseClient, "select">;

export type MaternityWillingnessRefusal =
	/** A mandatory work ban or a limits period accepts no willingness. */
	| "maternity_willingness_not_accepted"
	/** The effective time does not exist, or lies before now for a revocation. */
	| "maternity_willingness_effective_time"
	/** Nothing to revoke, or already willing. */
	| "maternity_willingness_unchanged";

/** A wall-clock time in the organization's timezone: `YYYY-MM-DD` and `HH:mm`. */
export interface EffectiveWallClock {
	readonly date: string;
	readonly time: string;
}

/** An event as org admins and the employee herself read it. */
export interface WillingnessEventView {
	readonly id: string;
	readonly eventKind: MaternityWillingnessEventKind;
	readonly provenance: MaternityWillingnessProvenance;
	readonly effectiveAt: Date;
	readonly recordedAt: Date;
}

export interface WillingnessView {
	/**
	 * Whether she is willing now, or from the first day of a period still to come; `scheduled` when
	 * she is not but a declaration takes effect later in the period; `ended` once it is over.
	 */
	readonly status: "willing" | "scheduled" | "not_willing" | "ended";
	/** When `scheduled` willingness starts, or `willing` ends before the period does; else null. */
	readonly changesAt: Date | null;
	/** Which events would change anything now, so that nothing the server refuses is offered. */
	readonly accepts: {
		/** A declaration effective now: hers, or one attested without a time. */
		readonly declarationNow: boolean;
		/** A declaration attested with some effective time, past or future. */
		readonly attestedDeclaration: boolean;
		/** A revocation, hers or attested. */
		readonly revocation: boolean;
	};
	/**
	 * The announced revocation, effective before or with the period's first day, that cuts off a
	 * declaration made now; she can declare again from then on. Null when none does.
	 */
	readonly announcedRevocationAt: Date | null;
	/** The organization's timezone, in which effective times are entered and shown. */
	readonly timezone: string;
	/** In recording order. */
	readonly events: readonly WillingnessEventView[];
}

function refuse(refusal: MaternityWillingnessRefusal, message: string): never {
	throw new ValidationError({ message, refusal });
}

function effectiveInstant(
	eventKind: MaternityWillingnessEventKind,
	wallClock: EffectiveWallClock | null,
	timezone: string,
	now: Instant,
): Instant {
	if (!wallClock) return now;
	let effectiveAt: Instant;
	try {
		effectiveAt = resolveManualWallClock({
			...wallClock,
			timezone,
			// The hour clocks repeat: whichever reading leaves her less time to be planned.
			disambiguation: eventKind === "declaration" ? "later" : "earlier",
		}).toInstant();
	} catch {
		refuse("maternity_willingness_effective_time", "The effective time does not exist");
	}
	if (eventKind === "revocation" && compareInstants(effectiveAt, now) < 0) {
		refuse("maternity_willingness_effective_time", "A revocation has effect for the future only");
	}
	return effectiveAt;
}

const sameSpans = (
	left: readonly { readonly start: Instant; readonly end: Instant }[],
	right: readonly { readonly start: Instant; readonly end: Instant }[],
) =>
	left.length === right.length &&
	left.every(
		(span, index) =>
			compareInstants(span.start, right[index].start) === 0 &&
			compareInstants(span.end, right[index].end) === 0,
	);

/** Whether one more event changes when she is willing in the period; one that does not is refused. */
function changesPeriod(
	events: readonly WillingnessEvent[],
	period: { readonly start: Instant; readonly end: Instant },
	eventKind: MaternityWillingnessEventKind,
	effectiveAt: Instant,
): boolean {
	const inPeriod = (all: readonly WillingnessEvent[]) =>
		willingSpansWithin(willingSpans(all), period);
	const next = { sequence: (events.at(-1)?.sequence ?? 0) + 1, eventKind, effectiveAt };
	return !sameSpans(inPeriod(events), inPeriod([...events, next]));
}

interface WillingnessWrite {
	readonly organizationId: string;
	readonly employeeId: string;
	readonly recordId: string;
	readonly eventKind: MaternityWillingnessEventKind;
	readonly actorUserId: string;
}

async function recordEvent(
	db: Pick<DatabaseClient, "transaction">,
	input: WillingnessWrite,
	provenance: MaternityWillingnessProvenance,
	wallClock: EffectiveWallClock | null,
): Promise<{ id: string }> {
	return inRecordWriteTransaction("recordWillingnessEvent", db, input, async (tx, audit) => {
		const [record] = await tx
			.select({
				workBanKind: employeeMaternityProtection.workBanKind,
				startsOn: employeeMaternityProtection.startsOn,
				endsOn: employeeMaternityProtection.endsOn,
				voidedAt: employeeMaternityProtection.voidedAt,
			})
			.from(employeeMaternityProtection)
			.where(
				and(
					eq(employeeMaternityProtection.id, input.recordId),
					eq(employeeMaternityProtection.organizationId, input.organizationId),
					eq(employeeMaternityProtection.employeeId, input.employeeId),
				),
			)
			.limit(1);
		if (!record || record.voidedAt) {
			throw new NotFoundError({
				message: "Record not found",
				entityType: "statutory_context",
				entityId: input.recordId,
			});
		}
		if (record.workBanKind !== "waivable") {
			refuse("maternity_willingness_not_accepted", "This period accepts no declaration");
		}

		const timezone = await loadOrganizationTimezone(tx, input.organizationId);
		// After the lock: later than every shift that went live before this event.
		const now = instantFromDate(dateFromInstant(systemClock.nowInstant()));
		const effectiveAt = effectiveInstant(input.eventKind, wallClock, timezone, now);

		const events =
			(await loadWillingnessEvents(tx, input.organizationId, [input.recordId])).get(
				input.recordId,
			) ?? [];
		const period = periodSpan(record, timezone);
		if (!changesPeriod(events, period, input.eventKind, effectiveAt)) {
			refuse("maternity_willingness_unchanged", "This changes nothing in the period");
		}

		const [row] = await tx
			.insert(employeeMaternityWillingnessEvent)
			.values({
				organizationId: input.organizationId,
				employeeId: input.employeeId,
				protectionRecordId: input.recordId,
				eventKind: input.eventKind,
				provenance,
				effectiveAt: dateFromInstant(effectiveAt),
				recordedAt: dateFromInstant(now),
				recordedBy: input.actorUserId,
			})
			.returning({ id: employeeMaternityWillingnessEvent.id });
		await audit.record(
			tx,
			auditEntry(
				input.eventKind === "declaration"
					? AuditAction.STATUTORY_PROTECTION_DECLARATION_RECORDED
					: AuditAction.STATUTORY_PROTECTION_REVOCATION_RECORDED,
				input,
				row.id,
			),
		);
		return row;
	});
}

/** The employee declares or revokes in Z8 herself, effective immediately. */
export function recordOwnWillingness(
	db: Pick<DatabaseClient, "transaction">,
	input: WillingnessWrite,
): Promise<{ id: string }> {
	return recordEvent(db, input, "employee_declaration", null);
}

/** An org admin attests her declaration or revocation; without `effectiveAt` it takes effect now. */
export function attestWillingness(
	db: Pick<DatabaseClient, "transaction">,
	input: WillingnessWrite & { readonly effectiveAt: EffectiveWallClock | null },
): Promise<{ id: string }> {
	return recordEvent(db, input, "org_admin_attestation", input.effectiveAt);
}

async function selectEvents(db: Reader, organizationId: string, recordIds: readonly string[]) {
	if (recordIds.length === 0) return [];
	return withoutBoundValues("selectWillingnessEvents", async () =>
		db
			.select({
				id: employeeMaternityWillingnessEvent.id,
				sequence: employeeMaternityWillingnessEvent.sequence,
				protectionRecordId: employeeMaternityWillingnessEvent.protectionRecordId,
				eventKind: employeeMaternityWillingnessEvent.eventKind,
				provenance: employeeMaternityWillingnessEvent.provenance,
				effectiveAt: employeeMaternityWillingnessEvent.effectiveAt,
				recordedAt: employeeMaternityWillingnessEvent.recordedAt,
			})
			.from(employeeMaternityWillingnessEvent)
			.where(
				and(
					eq(employeeMaternityWillingnessEvent.organizationId, organizationId),
					// Sorted, so callers passing the same records share one memoized read.
					inArray(
						employeeMaternityWillingnessEvent.protectionRecordId,
						[...new Set(recordIds)].sort(),
					),
				),
			)
			.orderBy(asc(employeeMaternityWillingnessEvent.sequence)),
	);
}

/** The records' events in recording order, by record. */
export async function loadWillingnessEvents(
	db: Reader,
	organizationId: string,
	recordIds: readonly string[],
): Promise<Map<string, WillingnessEvent[]>> {
	const result = new Map<string, WillingnessEvent[]>();
	for (const row of await selectEvents(db, organizationId, recordIds)) {
		const events = result.get(row.protectionRecordId) ?? [];
		events.push({
			sequence: row.sequence,
			eventKind: row.eventKind,
			effectiveAt: instantFromDate(row.effectiveAt),
		});
		result.set(row.protectionRecordId, events);
	}
	return result;
}

function currentWillingness(
	spans: readonly WillingSpan[],
	period: { readonly start: Instant; readonly end: Instant },
	now: Instant,
): Pick<WillingnessView, "status" | "changesAt"> {
	if (compareInstants(period.end, now) <= 0) return { status: "ended", changesAt: null };
	const from = laterInstant(now, period.start);
	const [next] = willingSpansWithin(spans, { start: from, end: period.end });
	if (!next) return { status: "not_willing", changesAt: null };
	if (compareInstants(next.start, from) > 0) {
		return { status: "scheduled", changesAt: dateFromInstant(next.start) };
	}
	const endsEarly = compareInstants(next.end, period.end) < 0;
	return { status: "willing", changesAt: endsEarly ? dateFromInstant(next.end) : null };
}

function acceptedEvents(
	events: readonly WillingnessEvent[],
	period: { readonly start: Instant; readonly end: Instant },
	now: Instant,
): WillingnessView["accepts"] {
	const declarationNow = changesPeriod(events, period, "declaration", now);
	// Whatever is not covered yet starts with the period or where willingness ends, and is declared
	// from its first minute on: effective times are entered to the minute.
	const gapStarts = [
		period.start,
		...willingSpansWithin(willingSpans(events), period).map((span) => span.end),
	];
	return {
		declarationNow,
		attestedDeclaration:
			declarationNow ||
			gapStarts.some((start) =>
				changesPeriod(
					events,
					period,
					"declaration",
					start.round({ smallestUnit: "minute", roundingMode: "ceil" }),
				),
			),
		// One for later ends no more than one effective now does.
		revocation: changesPeriod(events, period, "revocation", now),
	};
}

/** The last revocation still to come by the period's start: what a declaration made now runs into. */
function announcedRevocation(
	events: readonly WillingnessEvent[],
	period: { readonly start: Instant },
	now: Instant,
): Instant | null {
	const announced = events
		.filter(
			(event) =>
				event.eventKind === "revocation" &&
				compareInstants(event.effectiveAt, now) > 0 &&
				compareInstants(event.effectiveAt, period.start) <= 0,
		)
		.map((event) => event.effectiveAt);
	return announced.sort(compareInstants).at(-1) ?? null;
}

/** What org admins and the employee read of her willingness in waivable periods, by record. */
export async function loadWillingnessViews(
	db: Reader,
	organizationId: string,
	records: readonly { readonly id: string; readonly startsOn: string; readonly endsOn: string }[],
): Promise<Map<string, WillingnessView>> {
	const result = new Map<string, WillingnessView>();
	if (records.length === 0) return result;
	const timezone = await loadOrganizationTimezone(db, organizationId);
	const rows = await selectEvents(
		db,
		organizationId,
		records.map((record) => record.id),
	);
	const now = systemClock.nowInstant();
	for (const record of records) {
		const own = rows.filter((row) => row.protectionRecordId === record.id);
		const events = own.map((row) => ({ ...row, effectiveAt: instantFromDate(row.effectiveAt) }));
		const period = periodSpan(record, timezone);
		const current = currentWillingness(willingSpans(events), period, now);
		const announced =
			current.status === "willing" ? null : announcedRevocation(events, period, now);
		result.set(record.id, {
			...current,
			accepts: acceptedEvents(events, period, now),
			announcedRevocationAt: announced && dateFromInstant(announced),
			timezone,
			events: own.map(({ sequence: _, protectionRecordId: __, ...event }) => event),
		});
	}
	return result;
}

/** An event with who recorded it, as the personal data export shows it. */
export interface WillingnessEventForExport extends WillingnessEventView {
	readonly protectionRecordId: string;
	readonly recordedBy: string;
}

/** All of the employee's events, in recording order. Not a viewer's read, like the records' one. */
export async function readWillingnessEventsForExport(
	db: Reader,
	scope: { readonly organizationId: string; readonly employeeId: string },
): Promise<WillingnessEventForExport[]> {
	return withoutBoundValues("readWillingnessEventsForExport", async () =>
		db
			.select({
				id: employeeMaternityWillingnessEvent.id,
				protectionRecordId: employeeMaternityWillingnessEvent.protectionRecordId,
				eventKind: employeeMaternityWillingnessEvent.eventKind,
				provenance: employeeMaternityWillingnessEvent.provenance,
				effectiveAt: employeeMaternityWillingnessEvent.effectiveAt,
				recordedAt: employeeMaternityWillingnessEvent.recordedAt,
				recordedBy: employeeMaternityWillingnessEvent.recordedBy,
			})
			.from(employeeMaternityWillingnessEvent)
			.where(
				and(
					eq(employeeMaternityWillingnessEvent.organizationId, scope.organizationId),
					eq(employeeMaternityWillingnessEvent.employeeId, scope.employeeId),
				),
			)
			.orderBy(asc(employeeMaternityWillingnessEvent.sequence)),
	);
}
