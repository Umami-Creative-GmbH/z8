/**
 * The publish block on edits of published shifts (#1993). Saving a published shift keeps it
 * published, so a new date, time or assignee would go live without the publish gate. While the
 * organization blocks JArbSchG shift publication (maternity protection, #2058: always), the save runs the same statutory check for the
 * shift's day before and after the edit, and is refused when it newly blocks publication of the
 * edited shift, of another published shift or of recorded work of the same employee, or deepens such a block past
 * its limit. A blocking breach the edit leaves no worse in its scope (its judged day or week, its
 * release day, or its own shift on its day) does not refuse the save, also when a reordered day
 * moves it to another shift; carried to a day or week that had none, it is a new breach there
 * (`causedBlockingFindings`). A current sector exception lifts the block as at
 * publication; the edit that makes it stale is judged as if the breach had blocked before (eased
 * saves, deepened or carried elsewhere is refused), since the new state cannot be acknowledged
 * before it is saved. Drafts are judged when they are published; maternity limits (#2117) do not
 * count them here.
 */
import type { Instant, PlainDate } from "@/lib/datetime/temporal-core";
import type { DatabaseClient } from "@/lib/effect/services/database.service";
import type { StatutoryComplianceFinding } from "@/lib/scheduling/compliance/types";
import type { StatutoryFinding } from "../finding";
import { holdProtectionRecords } from "../maternity/protection-lock";
import { loadOrganizationStatutoryPreferences } from "../preferences";
import { onTakingWork } from "../maternity/work-restriction";
import { causedBlockingFindings, findingsInForce } from "./caused-blocking";
import {
	alwaysBlockingScheduleContributors,
	statutoryBlockingScheduleContributors,
} from "./contributors";
import { evaluateStatutoryFindings, toStatutoryComplianceFindings } from "./evaluate";

type Reader = Pick<DatabaseClient, "select" | "query" | "execute">;

export interface PublishedShiftEdit {
	readonly organizationId: string;
	/** Organization timezone. */
	readonly timezone: string;
	readonly shiftId: string;
	/** Whether the shift was published before the save. */
	readonly published: boolean;
	/** The assignee after the save. */
	readonly employeeId: string | null;
	/** Organization-local shift date after the save. */
	readonly date: PlainDate;
	/** Organization-local shift date before the save, when the edit may move the shift. */
	readonly previousDate?: PlainDate;
	readonly now: Instant;
}

/** The refusal raised inside the save transaction so the write rolls back. */
export class PublishedShiftEditBlocked extends Error {
	constructor(readonly blocking: readonly StatutoryComplianceFinding[]) {
		super("statutory_publication_blocked");
	}
}

/**
 * Runs `write` (which saves the shift) and refuses the save by throwing `PublishedShiftEditBlocked`
 * when it breaks the publish block. Call it inside the save's transaction with that transaction,
 * after locking the shift row (the lock order of `protection-lock.ts`).
 */
export async function guardPublishedShiftEdit<T>(
	db: Reader,
	edit: PublishedShiftEdit,
	write: () => Promise<T>,
): Promise<T> {
	if (!edit.published || !edit.employeeId) return write();
	// No maternity protection record is entered between the check and the save's commit (#2115).
	await holdProtectionRecords(db, edit.organizationId, [edit.employeeId]);
	const preferences = await loadOrganizationStatutoryPreferences(db, edit.organizationId);
	// Maternity protection always blocks (#2058); JArbSchG and BBiG only while the organization
	// blocks JArbSchG shift publication.
	const contributors = preferences.blockJarbschgShiftPublish
		? statutoryBlockingScheduleContributors
		: alwaysBlockingScheduleContributors;

	const employeeId = edit.employeeId;
	// Before and after are judged on the same days: the shift's day before the save and after it.
	// A breach the shift takes with it to another day is then the same finding on both sides.
	const days = [edit.date];
	if (edit.previousDate && !edit.previousDate.equals(edit.date)) days.push(edit.previousDate);
	// Only monitors that can block publication: the save holds the shift row locked. One day after
	// another: `db` is the save's transaction (one connection). Unlike Staffing and publication it
	// reads afresh after the save (no `memoizedReader`): the save is what it judges.
	const evaluate = async () => {
		const findings: StatutoryFinding[] = [];
		for (const day of days) {
			findings.push(
				...(await evaluateStatutoryFindings(
					db,
					{
						organizationId: edit.organizationId,
						timezone: edit.timezone,
						window: { start: day.toString(), endExclusive: day.add({ days: 1 }).toString() },
						employeeIds: [employeeId],
						now: edit.now,
						draftsGoingLive: [],
					},
					contributors,
				)),
			);
		}
		return findings;
	};
	const before = await evaluate();
	const saved = await write();
	// Only what the edit causes blocks it: a blocking finding absent before the save, or one it
	// deepens past its limit (a longer week, a shorter rest). A breach the shift already had (e.g.
	// published before the org turned the block on) does not lock its notes, colour or an edit
	// that eases it, also when the edit reorders the day and the breach moves to another shift.
	const caused = causedBlockingFindings(before, await evaluate());
	if (caused.length === 0) return saved;

	const edited = `shift:${edit.shiftId}`;
	const inForce = new Set(
		await findingsInForce(
			db,
			edit.organizationId,
			caused.filter((finding) => finding.subjectKey !== edited),
		),
	);
	const blocking = caused.filter(
		(finding) => finding.subjectKey === edited || inForce.has(finding),
	);
	if (blocking.length > 0) {
		// An edit that takes a substitute day is what conflicts, not the work it is taken from (#2120).
		throw new PublishedShiftEditBlocked(
			toStatutoryComplianceFindings(
				blocking.flatMap((finding) =>
					onTakingWork(finding, ({ subjectKey }) => subjectKey === edited),
				),
			),
		);
	}
	return saved;
}
