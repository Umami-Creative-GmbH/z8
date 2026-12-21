/**
 * PostgreSQL contract (#2275): coworkers' approved leave lowers the available headcount only while
 * it takes them off duty, in the requester's preview and in legacy and canonical inbox requests
 * alike, and only this organization's leave counts.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	absenceCategory,
	absenceEntry,
	approvalRequest,
	approvalStageAssignment,
	approvalWorkflow,
	approvalWorkflowRollout,
	approvalWorkflowStage,
	coverageRule,
	location,
	locationSubarea,
	shift,
	timeRecord,
} from "@/db/schema";
import { loadAbsenceCoverageEvidence } from "@/lib/absences/coverage-evidence.server";
import { dateFromInstant, parseInstant } from "@/lib/datetime/temporal-core";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { shiftStoredDate } from "@/lib/scheduling/shift-date";
import type { AbsenceSubmittedCoverage } from "../evidence/absence-facts";
import {
	captureAbsenceSubmittedRevision,
	captureLegacyAbsenceSubmittedRevision,
} from "../evidence/store";
import { loadAbsenceCoverageTriageEvidence } from "./absence-coverage-evidence";
import { snapshot } from "./absence-coverage-evidence.test-fixture";
import type { ApprovalInboxTriageTarget } from "./triage-evidence";

const ZONE = "Europe/Berlin";
const FRIDAY = "2026-10-23";
const SATURDAY = "2026-10-24";
type Weekday = typeof coverageRule.$inferInsert.dayOfWeek;

let fixture: LifecycleDatabaseFixture;
let areaId: string;
let categoryId: string;
let coworkers: string[];

function one<T>(rows: readonly T[]): T {
	const [row] = rows;
	if (!row) throw new Error("Missing fixture row");
	return row;
}

beforeEach(async () => {
	fixture = await createLifecycleDatabaseFixture();
	const { organizationId, ownerUserId } = fixture;
	await fixture.pool.query("update organization set timezone=$2 where id=$1", [
		organizationId,
		ZONE,
	]);
	const site = one(
		await fixture.db
			.insert(location)
			.values({ organizationId, name: "Office", createdBy: ownerUserId })
			.returning(),
	);
	areaId = one(
		await fixture.db
			.insert(locationSubarea)
			.values({ locationId: site.id, name: "Front desk", createdBy: ownerUserId })
			.returning(),
	).id;
	categoryId = await category();
	coworkers = [];
	for (let index = 0; index < 3; index++) coworkers.push((await fixture.seedEmployee()).employeeId);
});
afterEach(async () => {
	await fixture?.close();
});

async function category(
	overrides: Partial<typeof absenceCategory.$inferInsert> = {},
): Promise<string> {
	return one(
		await fixture.db
			.insert(absenceCategory)
			.values({
				organizationId: fixture.organizationId,
				type: "vacation",
				name: "Confidential reason",
				...overrides,
			})
			.returning(),
	).id;
}

async function roster(startTime: string, endTime: string) {
	await fixture.db.insert(shift).values(
		[fixture.employeeId, ...coworkers].map((employeeId) => ({
			organizationId: fixture.organizationId,
			employeeId,
			subareaId: areaId,
			date: shiftStoredDate(FRIDAY, ZONE),
			startTime,
			endTime,
			status: "published" as const,
			createdBy: fixture.ownerUserId,
		})),
	);
}

async function rule(dayOfWeek: Weekday, startTime: string, endTime: string) {
	await fixture.db.insert(coverageRule).values({
		organizationId: fixture.organizationId,
		subareaId: areaId,
		dayOfWeek,
		startTime,
		endTime,
		minimumStaffCount: 3,
		createdBy: fixture.ownerUserId,
	});
}

/** Explicit hours as every writer stores them: a morning marker plus the canonical record. */
async function leaveHours(
	employeeId: string,
	start: string,
	end: string,
	overrides: {
		status?: "approved" | "pending" | "rejected";
		categoryId?: string;
		origin?: "manual" | "system";
		record?: false;
	} = {},
) {
	const status = overrides.status ?? "approved";
	const record =
		overrides.record === false
			? null
			: one(
					await fixture.db
						.insert(timeRecord)
						.values({
							organizationId: fixture.organizationId,
							employeeId,
							recordKind: "absence",
							startAt: dateFromInstant(parseInstant(`${start}:00Z`)),
							endAt: dateFromInstant(parseInstant(`${end}:00Z`)),
							durationMinutes: 120,
							approvalState: status,
							origin: overrides.origin ?? "manual",
							createdBy: fixture.ownerUserId,
							updatedBy: fixture.ownerUserId,
						})
						.returning(),
				);
	return one(
		await fixture.db
			.insert(absenceEntry)
			.values({
				organizationId: fixture.organizationId,
				employeeId,
				categoryId: overrides.categoryId ?? categoryId,
				startDate: start.slice(0, 10),
				endDate: start.slice(0, 10),
				startPeriod: "am",
				endPeriod: "am",
				status,
				canonicalRecordId: record?.id ?? null,
			})
			.returning(),
	);
}

function preview(startDate = FRIDAY, endDate = FRIDAY) {
	return loadAbsenceCoverageEvidence({
		organizationId: fixture.organizationId,
		employeeId: fixture.employeeId,
		timezone: ZONE,
		request: { startDate, endDate, durationKind: "full_day" },
	});
}

async function legacyRequest(coverage: AbsenceSubmittedCoverage) {
	const { organizationId, employeeId } = fixture;
	const period = coverage.kind === "full_day" ? "full_day" : "am";
	const entry = {
		startDate: coverage.startDate,
		endDate: coverage.kind === "explicit_partial" ? coverage.startDate : coverage.endDate,
		startPeriod: period,
		endPeriod: period,
	} as const;
	const absence = one(
		await fixture.db
			.insert(absenceEntry)
			.values({ organizationId, employeeId, categoryId, ...entry })
			.returning(),
	);
	const request = one(
		await fixture.db
			.insert(approvalRequest)
			.values({
				organizationId,
				entityType: "absence_entry",
				entityId: absence.id,
				requestedBy: employeeId,
				approverId: fixture.ownerEmployeeId,
			})
			.returning(),
	);
	const template = snapshot.revision;
	if (!template) throw new Error("Missing fixture revision");
	const submission = {
		organizationId,
		requestCycleKey: randomUUID(),
		submittedAt: parseInstant("2026-10-18T08:00:00Z"),
		facts: {
			...template.facts,
			organizationId,
			absenceId: absence.id,
			subjectEmployeeId: employeeId,
			requesterEmployeeId: employeeId,
			categoryId,
			coverage,
			compatibility: {
				entry,
				canonicalRecord: {
					...template.facts.compatibility.canonicalRecord,
					id: randomUUID(),
				},
			},
		},
		labels: {
			subjectName: "Subject",
			requesterName: "Subject",
			submitterName: "Subject",
			categoryName: "Confidential reason",
		},
		submitter: { kind: "employee" as const, employeeId, userId: null },
	};
	await captureLegacyAbsenceSubmittedRevision(fixture.db, {
		...submission,
		legacy: { approvalRequestId: request.id, chainInstanceId: null, observedWorkflowId: null },
	});
	const target: ApprovalInboxTriageTarget = {
		context: {
			organizationId,
			requestId: request.id,
			entityId: absence.id,
			revision: null,
			scope: "submitted_request",
		},
		requestKind: "absence",
		type: "absence_entry",
		status: "pending",
		createdAt: "2026-10-18T08:00:00Z",
		priority: "normal",
		authority: "compatibility_request",
	};
	return { target, submission, absenceId: absence.id };
}

/** The same request under canonical authority. */
async function asCanonical({
	target,
	submission,
	absenceId,
}: Awaited<ReturnType<typeof legacyRequest>>): Promise<ApprovalInboxTriageTarget> {
	const { organizationId, employeeId } = fixture;
	await fixture.db
		.insert(approvalWorkflowRollout)
		.values({ organizationId, workflowType: "absence", lifecycleMode: "canonical" });
	const workflow = one(
		await fixture.db
			.insert(approvalWorkflow)
			.values({
				organizationId,
				workflowType: "absence",
				sourceType: "absence_entry",
				sourceId: absenceId,
				requesterEmployeeId: employeeId,
				currentStageOrder: 1,
				policySnapshot: {},
				contextSnapshot: {},
				displaySnapshot: {},
			})
			.returning(),
	);
	const stage = one(
		await fixture.db
			.insert(approvalWorkflowStage)
			.values({
				organizationId,
				workflowId: workflow.id,
				sequence: 1,
				label: "Review",
				resolverSnapshot: {},
				activationMode: "all",
				status: "pending",
			})
			.returning(),
	);
	const assignment = one(
		await fixture.db
			.insert(approvalStageAssignment)
			.values({
				organizationId,
				workflowId: workflow.id,
				stageId: stage.id,
				sequence: 1,
				approverEmployeeId: fixture.ownerEmployeeId,
			})
			.returning(),
	);
	await fixture.db
		.update(absenceEntry)
		.set({ approvalWorkflowId: workflow.id })
		.where(eq(absenceEntry.id, absenceId));
	await captureAbsenceSubmittedRevision(fixture.db, { ...submission, workflowId: workflow.id });
	return {
		...target,
		authority: "canonical_assignment",
		context: { ...target.context, requestId: assignment.id },
	};
}

const inbox = (target: ApprovalInboxTriageTarget) =>
	loadAbsenceCoverageTriageEvidence(target, { database: fixture.db });

describe("a coworker's leave of 14:00-16:00 on a Friday staffed with exactly the minimum", () => {
	const interval = { date: FRIDAY, startTime: "14:00", endTime: "16:00", minimumStaffCount: 3 };

	beforeEach(async () => {
		await roster("09:00", "17:00");
		await rule("friday", "09:00", "17:00");
	});

	it("is a shortage on both surfaces, under both authorities, that reveals no one", async () => {
		const request = await legacyRequest({ kind: "full_day", startDate: FRIDAY, endDate: FRIDAY });
		expect((await preview()).coverage).toEqual({ status: "complete", gaps: [], risks: [] });
		expect((await inbox(request.target)).evidence).toMatchObject([{ state: "clear" }]);

		const leave = await leaveHours(coworkers[0] ?? "", `${FRIDAY}T14:00`, `${FRIDAY}T16:00`);
		const requester = await preview();
		const legacy = await inbox(request.target);
		const canonical = await inbox(await asCanonical(request));

		expect(requester.coverage).toEqual({
			status: "complete",
			gaps: [],
			risks: [expect.objectContaining({ ...interval, staffCountAfterAbsence: 2 })],
		});
		for (const { evidence } of [legacy, canonical]) {
			expect(evidence).toHaveLength(1);
			expect(evidence[0]).toMatchObject({
				state: "finding",
				reason: "staffing_shortfall",
				facts: { ...interval, staffCount: 2, subareaName: "Front desk" },
			});
		}
		const responses = JSON.stringify([requester, legacy, canonical]);
		for (const hidden of [...coworkers, leave.id, categoryId, "Confidential reason"]) {
			expect(responses).not.toContain(hidden);
		}
	});

	it("matters to an approver only within the requested hours", async () => {
		await leaveHours(coworkers[0] ?? "", `${FRIDAY}T14:00`, `${FRIDAY}T16:00`);
		const hours = {
			kind: "explicit_partial",
			startDate: FRIDAY,
			endDate: FRIDAY,
			overnight: false,
			wallClockZone: "not_captured",
		} as const;
		const before = await legacyRequest({ ...hours, startTime: "10:00", endTime: "14:00" });
		expect((await inbox(before.target)).evidence).toMatchObject([{ state: "clear" }]);
		const across = await legacyRequest({ ...hours, startTime: "15:00", endTime: "17:00" });
		expect((await inbox(across.target)).evidence).toMatchObject([
			{ state: "finding", facts: { startTime: "15:00", endTime: "16:00", staffCount: 2 } },
		]);
	});

	it("stays uncertain without a record that confirms the hours, and while undecided", async () => {
		const request = await legacyRequest({ kind: "full_day", startDate: FRIDAY, endDate: FRIDAY });
		for (const overrides of [
			{ record: false },
			{ origin: "system" },
			{ status: "pending" },
		] as const) {
			const leave = await leaveHours(
				coworkers[0] ?? "",
				`${FRIDAY}T14:00`,
				`${FRIDAY}T16:00`,
				overrides,
			);
			expect((await preview()).coverage).toEqual({
				status: "incomplete",
				gaps: ["leave_unverified"],
				risks: [],
			});
			expect((await inbox(request.target)).evidence).toMatchObject([
				{ state: "unknown", facts: { limitation: "colleague_absence_coverage_unverified" } },
			]);
			await fixture.db.delete(absenceEntry).where(eq(absenceEntry.id, leave.id));
		}
	});

	it("ignores rejected and work-time-required absences and other organizations' records", async () => {
		const homeOffice = await category({ type: "home_office", requiresWorkTime: true });
		await leaveHours(coworkers[0] ?? "", `${FRIDAY}T14:00`, `${FRIDAY}T16:00`, {
			status: "rejected",
		});
		await leaveHours(coworkers[1] ?? "", `${FRIDAY}T14:00`, `${FRIDAY}T16:00`, {
			categoryId: homeOffice,
		});
		const foreign = await fixture.createOrganization();
		const foreignCategory = await category({ organizationId: foreign });
		await leaveHours(coworkers[2] ?? "", `${FRIDAY}T14:00`, `${FRIDAY}T16:00`, {
			categoryId: foreignCategory,
		});
		const request = await legacyRequest({ kind: "full_day", startDate: FRIDAY, endDate: FRIDAY });
		expect((await preview()).coverage).toEqual({ status: "complete", gaps: [], risks: [] });
		expect((await inbox(request.target)).evidence).toMatchObject([{ state: "clear" }]);
	});
});

it("keeps the inbox's proven shortage when only the leave read fails", async () => {
	coworkers = coworkers.slice(0, 2);
	await roster("09:00", "17:00");
	await rule("friday", "09:00", "17:00");
	const { target } = await legacyRequest({
		kind: "full_day",
		startDate: FRIDAY,
		endDate: FRIDAY,
	});
	const { absenceEntry: entries } = fixture.db.query;
	const failure = vi.spyOn(entries, "findMany").mockImplementation((() => {
		throw new Error("leave unavailable");
	}) as never);
	try {
		expect((await inbox(target)).evidence).toMatchObject([
			{ state: "finding", facts: { staffCount: 2, minimumStaffCount: 3 } },
			{ state: "unknown", facts: { limitation: "colleague_absence_coverage_unverified" } },
		]);
	} finally {
		failure.mockRestore();
	}
});

it("keeps a verified day off when only the recorded hours of other leave cannot be read", async () => {
	await roster("09:00", "17:00");
	await rule("friday", "09:00", "17:00");
	await fixture.db.insert(absenceEntry).values({
		organizationId: fixture.organizationId,
		employeeId: coworkers[0] ?? "",
		categoryId,
		startDate: FRIDAY,
		endDate: FRIDAY,
		status: "approved",
	});
	await leaveHours(coworkers[1] ?? "", `${FRIDAY}T14:00`, `${FRIDAY}T16:00`);
	const { target } = await legacyRequest({
		kind: "full_day",
		startDate: FRIDAY,
		endDate: FRIDAY,
	});
	const failure = vi.spyOn(fixture.db.query.timeRecord, "findMany").mockImplementation((() => {
		throw new Error("records unavailable");
	}) as never);
	try {
		expect((await inbox(target)).evidence).toMatchObject([
			{ state: "finding", facts: { startTime: "09:00", endTime: "17:00", staffCount: 2 } },
			{ state: "unknown", facts: { limitation: "colleague_absence_coverage_unverified" } },
		]);
	} finally {
		failure.mockRestore();
	}
});

it("keeps shortages of the organization's own areas beside a shift in a foreign one", async () => {
	coworkers = coworkers.slice(0, 2);
	await roster("09:00", "17:00");
	await rule("friday", "09:00", "17:00");
	const foreign = await fixture.createOrganization();
	const foreignSite = one(
		await fixture.db
			.insert(location)
			.values({ organizationId: foreign, name: "Elsewhere", createdBy: fixture.ownerUserId })
			.returning(),
	);
	const foreignArea = one(
		await fixture.db
			.insert(locationSubarea)
			.values({
				locationId: foreignSite.id,
				name: "Private foreign area",
				createdBy: fixture.ownerUserId,
			})
			.returning(),
	);
	await fixture.db.insert(shift).values({
		organizationId: fixture.organizationId,
		employeeId: fixture.employeeId,
		subareaId: foreignArea.id,
		date: shiftStoredDate("2026-10-22", ZONE),
		startTime: "09:00",
		endTime: "17:00",
		status: "published",
		createdBy: fixture.ownerUserId,
	});
	const range = { startDate: "2026-10-22", endDate: FRIDAY };
	const { target } = await legacyRequest({ kind: "full_day", ...range });
	const requester = await preview(range.startDate, range.endDate);
	const approver = await inbox(target);
	expect(requester.coverage).toMatchObject({
		status: "incomplete",
		gaps: ["read_failed"],
		risks: [{ date: FRIDAY, staffCountAfterAbsence: 2 }],
	});
	expect(approver.evidence).toMatchObject([
		{ state: "finding", facts: { date: FRIDAY, staffCount: 2 } },
		{ state: "unknown", facts: { limitation: "published_shifts_not_verified" } },
	]);
	expect(JSON.stringify([requester, approver])).not.toContain("Private foreign area");
});

it("never shows the requester a subarea of another organization", async () => {
	await roster("09:00", "17:00");
	await rule("friday", "09:00", "17:00");
	const foreign = await fixture.createOrganization();
	const foreignSite = one(
		await fixture.db
			.insert(location)
			.values({ organizationId: foreign, name: "Elsewhere", createdBy: fixture.ownerUserId })
			.returning(),
	);
	await fixture.db
		.update(locationSubarea)
		.set({ locationId: foreignSite.id, name: "Private foreign area" })
		.where(eq(locationSubarea.id, areaId));
	const evidence = await preview();
	expect(evidence).toEqual({
		affectedShifts: [],
		coverage: { status: "incomplete", gaps: ["read_failed"], risks: [] },
	});
});

it("finds leave of 01:00-03:00 in a shift planned the evening before", async () => {
	await roster("22:00", "06:00");
	await rule("friday", "22:00", "23:59");
	await rule("saturday", "00:00", "06:00");
	await leaveHours(coworkers[0] ?? "", `${SATURDAY}T01:00`, `${SATURDAY}T03:00`);
	const interval = { date: SATURDAY, startTime: "01:00", endTime: "03:00", shiftDate: FRIDAY };
	for (const startDate of [FRIDAY, SATURDAY]) {
		expect((await preview(startDate, SATURDAY)).coverage).toEqual({
			status: "complete",
			gaps: [],
			risks: [expect.objectContaining({ ...interval, staffCountAfterAbsence: 2 })],
		});
		const request = await legacyRequest({ kind: "full_day", startDate, endDate: SATURDAY });
		expect((await inbox(request.target)).evidence).toMatchObject([
			{ state: "finding", facts: { ...interval, staffCount: 2 } },
		]);
	}
});

it("reads leave entered overnight, stored on the evening before the requested day", async () => {
	await roster("22:00", "06:00");
	await rule("saturday", "00:00", "06:00");
	await leaveHours(coworkers[0] ?? "", `${FRIDAY}T23:00`, `${SATURDAY}T02:00`);
	const request = await legacyRequest({ kind: "full_day", startDate: SATURDAY, endDate: SATURDAY });
	const interval = { date: SATURDAY, startTime: "00:00", endTime: "02:00" };
	expect((await preview(SATURDAY, SATURDAY)).coverage.risks).toEqual([
		expect.objectContaining(interval),
	]);
	expect((await inbox(request.target)).evidence).toMatchObject([
		{ state: "finding", facts: interval },
	]);
});
