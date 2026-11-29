/**
 * Child requests on PostgreSQL (#2109, spec #2107, ADR 0015): the employee asks
 * to add, correct or remove exactly one child, decided through the
 * `personal_details_change` approval kind. One open request per recorded child;
 * any number of open requests to add one.
 *
 * Local contract: pnpm --filter webapp test:integration src/lib/organization/personal-details
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_INBOX_READS } from "@/lib/approvals/inbox/canonical-inbox-reads";
import { approveApprovalInboxItem } from "@/lib/approvals/inbox/decision-service";
import {
	getApprovalInboxDetail,
	getApprovalInboxListFromSources,
} from "@/lib/approvals/inbox/read-service";
import { parseInstant } from "@/lib/datetime/temporal-core";
import { sendEmail } from "@/lib/email/email-service";
import {
	createLifecycleDatabaseFixture,
	type LifecycleDatabaseFixture,
	type SeededEmployee,
} from "@/lib/employee-lifecycle/testing/database.test.fixture";
import { getSelfServiceRequests } from "@/lib/self-service-requests/get-self-service-requests";
import type { ChildInput } from "./child";
import {
	addChild,
	type ChildRequestInput,
	correctChild,
	decidePersonalDetailsRequest,
	listOwnPersonalDetailsRequests,
	readPersonalDetails,
	removeChild,
	requestChildChange,
	withdrawPersonalDetailsRequest,
} from "./personal-details";

vi.mock("@/lib/email/email-service", async (importOriginal) =>
	(await import("@/test/integration-harness")).emailService(importOriginal),
);
vi.mock("@/lib/approvals/delivery/kick", async () =>
	(await import("@/test/integration-harness")).deliveryKick(),
);

const LENA: ChildInput = {
	firstName: "Lena",
	lastName: "Mustermann",
	dateOfBirth: "2019-04-03",
	gender: "female",
};
const BEN: ChildInput = { firstName: "Ben", dateOfBirth: "2023-08-15" };
const MAX: ChildInput = { firstName: "Max", dateOfBirth: "2026-11-01" };

describe("child requests", () => {
	vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
	let fixture: LifecycleDatabaseFixture;
	let organizationId: string;
	let admin: SeededEmployee;
	let worker: SeededEmployee;
	// 28 November 2026, 11:00 in Berlin.
	const clock = { nowInstant: () => parseInstant("2026-11-28T10:00:00Z") };

	beforeAll(async () => {
		fixture = await createLifecycleDatabaseFixture();
	});
	afterAll(async () => {
		await fixture.close();
	});
	beforeEach(async () => {
		vi.mocked(sendEmail).mockClear();
		organizationId = await fixture.createOrganization();
		await fixture.pool.query("update organization set timezone = 'Europe/Berlin' where id = $1", [
			organizationId,
		]);
		admin = await fixture.seedEmployee({ organizationId, role: "admin" });
		worker = await fixture.seedEmployee({ organizationId });
	});

	function request(requester: SeededEmployee, input: ChildRequestInput) {
		return requestChildChange(
			{ organizationId, actorUserId: requester.userId, ...input },
			{ clock },
		);
	}

	function decide(
		decider: SeededEmployee,
		requestId: string,
		decision: "approve" | "reject",
		reason?: string,
	) {
		return decidePersonalDetailsRequest(
			{ organizationId, actorUserId: decider.userId, requestId, decision, reason },
			{ clock },
		);
	}

	async function record(target: SeededEmployee, value: ChildInput) {
		return (
			await addChild(
				{ organizationId, actorUserId: admin.userId, employeeId: target.employeeId, value },
				{ clock },
			)
		).childId;
	}

	async function childrenOf(employee: SeededEmployee) {
		const details = await readPersonalDetails(
			{ organizationId, actorUserId: employee.userId, employeeId: employee.employeeId },
			{ clock },
		);
		return details?.children ?? null;
	}

	it("adds the asked child once an org admin approves the request", async () => {
		const { requestId, status } = await request(worker, {
			action: "add",
			value: LENA,
			reason: "Born in April",
		});
		expect(status).toBe("open");
		expect(await childrenOf(worker)).toEqual([]);

		await expect(decide(admin, requestId, "approve")).resolves.toEqual({ status: "approved" });

		expect(await childrenOf(worker)).toEqual([
			{
				id: expect.any(String),
				firstName: "Lena",
				lastName: "Mustermann",
				dateOfBirth: "2019-04-03",
				gender: "female",
			},
		]);
	});

	function withdraw(requester: SeededEmployee, requestId: string) {
		return withdrawPersonalDetailsRequest(
			{ organizationId, actorUserId: requester.userId, requestId },
			{ clock },
		);
	}

	function ownRequests(employee: SeededEmployee) {
		return listOwnPersonalDetailsRequests(
			{ organizationId, actorUserId: employee.userId },
			{ clock },
		);
	}

	/** Closes the person's open stint and opens one of `kind` from `day`, as a conversion does. */
	async function convert(person: SeededEmployee, kind: "employee" | "contractor", day: string) {
		const at = `${day}T00:00:00Z`;
		await fixture.pool.query(
			`update employee_employment_period set status = 'closed', ended_at = $2
			 where employee_id = $1 and status = 'open'`,
			[person.employeeId, at],
		);
		await fixture.pool.query(
			`insert into employee_employment_period
			 (organization_id, employee_id, status, started_at, start_provenance, engagement_kind)
			 values ($1, $2, 'open', $3, 'recorded', $4)`,
			[organizationId, person.employeeId, at, kind],
		);
		await fixture.pool.query("update employee set engagement_kind = $2 where id = $1", [
			person.employeeId,
			kind,
		]);
	}

	describe("requesting", () => {
		it("validates the asked child as a direct change is, storing nothing when refused", async () => {
			await expect(
				request(worker, { action: "add", value: { firstName: "", dateOfBirth: "2026-11-29" } }),
			).rejects.toMatchObject({
				code: "invalid_input",
				details: {
					fields: { firstName: "first_name_required", dateOfBirth: "date_of_birth_future" },
				},
			});
			expect(await ownRequests(worker)).toEqual([]);
		});

		it("allows any number of open requests to add a child, for twins", async () => {
			const first = await request(worker, { action: "add", value: MAX });
			const second = await request(worker, {
				action: "add",
				value: { ...MAX, firstName: "Moritz" },
			});
			expect([first.status, second.status]).toEqual(["open", "open"]);

			await decide(admin, first.requestId, "approve");
			await decide(admin, second.requestId, "approve");
			expect((await childrenOf(worker))?.map((child) => child.firstName).toSorted()).toEqual([
				"Max",
				"Moritz",
			]);
		});

		it("allows one open request per recorded child, next to requests for its siblings", async () => {
			const lena = await record(worker, LENA);
			const ben = await record(worker, BEN);
			const correction = await request(worker, {
				action: "correct",
				childId: lena,
				changes: { ...LENA, firstName: "Lenna" },
			});
			await expect(
				request(worker, { action: "remove", childId: lena, reason: "Entered twice" }),
			).rejects.toMatchObject({ code: "request_open" });
			await expect(
				request(worker, { action: "remove", childId: ben, reason: "Entered twice" }),
			).resolves.toMatchObject({ status: "open" });
			await expect(request(worker, { action: "add", value: MAX })).resolves.toMatchObject({
				status: "open",
			});

			await withdraw(worker, correction.requestId);
			await expect(
				request(worker, { action: "remove", childId: lena, reason: "Entered twice" }),
			).resolves.toMatchObject({ status: "open" });
		});

		it("refuses a correction that changes nothing, and any request about a child not recorded for them", async () => {
			const lena = await record(worker, LENA);
			const colleague = await fixture.seedEmployee({ organizationId });
			const theirs = await record(colleague, BEN);

			await expect(
				request(worker, {
					action: "correct",
					childId: lena,
					changes: { ...LENA, lastName: " Mustermann " },
				}),
			).rejects.toMatchObject({ code: "child_unchanged" });
			await expect(
				request(worker, { action: "remove", childId: theirs, reason: "Not mine" }),
			).rejects.toMatchObject({ code: "child_not_found" });
		});

		it("needs a reason to remove a child", async () => {
			const lena = await record(worker, LENA);
			await expect(
				request(worker, { action: "remove", childId: lena, reason: "  " }),
			).rejects.toMatchObject({
				code: "invalid_input",
				details: { fields: { reason: "reason_required" } },
			});
		});
	});

	describe("approving", () => {
		it("applies a correction to that child only, and only the fields it asked to change", async () => {
			const lena = await record(worker, LENA);
			const ben = await record(worker, BEN);
			const { requestId } = await request(worker, {
				action: "correct",
				childId: lena,
				changes: { ...LENA, firstName: "Lenna" },
			});
			// Meanwhile HR corrects the gender, which the request did not ask about.
			await correctChild(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					childId: lena,
					changes: { gender: "other" },
				},
				{ clock },
			);

			await decide(admin, requestId, "approve");

			expect(await childrenOf(worker)).toEqual([
				{
					id: lena,
					firstName: "Lenna",
					lastName: "Mustermann",
					dateOfBirth: "2019-04-03",
					gender: "other",
				},
				{ id: ben, firstName: "Ben", lastName: null, dateOfBirth: "2023-08-15", gender: null },
			]);
		});

		it("keeps a decider's correction made before the employee sent theirs, which asked only for other fields", async () => {
			const lena = await record(worker, LENA);
			// The employee opens the correction form; meanwhile HR corrects the date of birth.
			await correctChild(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					childId: lena,
					changes: { dateOfBirth: "2019-04-30" },
				},
				{ clock },
			);
			// The employee's form, opened before, sends only the first name it changed.
			const { requestId } = await request(worker, {
				action: "correct",
				childId: lena,
				changes: { firstName: "Lenna" },
			});

			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({
					id: requestId,
					child: { ...LENA, dateOfBirth: "2019-04-30" },
					proposed: { ...LENA, firstName: "Lenna", dateOfBirth: "2019-04-30" },
				}),
			]);
			await decide(admin, requestId, "approve");

			expect(await childrenOf(worker)).toEqual([
				{ id: lena, ...LENA, firstName: "Lenna", dateOfBirth: "2019-04-30" },
			]);
		});

		it("removes the asked child only", async () => {
			const lena = await record(worker, LENA);
			const ben = await record(worker, BEN);
			const { requestId } = await request(worker, {
				action: "remove",
				childId: lena,
				reason: "Entered twice",
			});

			await decide(admin, requestId, "approve");

			expect((await childrenOf(worker))?.map((child) => child.id)).toEqual([ben]);
		});

		it("refuses to approve a correction or removal of a child removed since, which can still be rejected or withdrawn", async () => {
			const lena = await record(worker, LENA);
			const ben = await record(worker, BEN);
			const correction = await request(worker, {
				action: "correct",
				childId: lena,
				changes: { ...LENA, firstName: "Lenna" },
			});
			const removal = await request(worker, { action: "remove", childId: ben, reason: "Twice" });
			for (const childId of [lena, ben]) {
				await removeChild(
					{
						organizationId,
						actorUserId: admin.userId,
						employeeId: worker.employeeId,
						childId,
						reason: "duplicate",
					},
					{ clock },
				);
			}

			await expect(decide(admin, correction.requestId, "approve")).rejects.toMatchObject({
				code: "child_not_found",
			});
			await expect(decide(admin, removal.requestId, "approve")).rejects.toMatchObject({
				code: "child_not_found",
			});
			expect(await childrenOf(worker)).toEqual([]);

			await expect(
				decide(admin, correction.requestId, "reject", "Already removed"),
			).resolves.toEqual({ status: "rejected" });
			await expect(withdraw(worker, removal.requestId)).resolves.toEqual({ status: "withdrawn" });
		});

		it("keeps the child's id and the values a request captured, readable after the child is removed", async () => {
			const lena = await record(worker, LENA);
			const { requestId } = await request(worker, {
				action: "remove",
				childId: lena,
				reason: "Entered on the wrong employee",
			});
			await decide(admin, requestId, "approve");

			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({
					id: requestId,
					part: "child",
					action: "remove",
					childId: lena,
					status: "approved",
					reason: "Entered on the wrong employee",
					child: {
						firstName: "Lena",
						lastName: "Mustermann",
						dateOfBirth: "2019-04-03",
						gender: "female",
					},
					proposed: null,
				}),
			]);
		});

		it("keeps the id of the child an approved addition created, and none for an addition not approved", async () => {
			const approved = await request(worker, { action: "add", value: LENA });
			const rejected = await request(worker, { action: "add", value: LENA });
			await decide(admin, approved.requestId, "approve");
			await decide(admin, rejected.requestId, "reject", "Asked twice");

			const [lena] = (await childrenOf(worker)) ?? [];
			expect(lena?.id).toEqual(expect.any(String));
			const requests = await ownRequests(worker);
			expect(requests.find((entry) => entry.id === approved.requestId)).toMatchObject({
				action: "add",
				status: "approved",
				childId: lena?.id,
			});
			expect(requests.find((entry) => entry.id === rejected.requestId)).toMatchObject({
				action: "add",
				status: "rejected",
				childId: null,
			});
		});

		it("approves at once when no one but the requester may decide", async () => {
			organizationId = await fixture.createOrganization();
			const sole = await fixture.seedEmployee({ organizationId, role: "admin" });

			const { status } = await request(sole, { action: "add", value: LENA });

			expect(status).toBe("approved");
			expect((await childrenOf(sole))?.map((child) => child.firstName)).toEqual(["Lena"]);
		});
	});

	describe("External Contractors", () => {
		it("cannot request a child change", async () => {
			const contractor = await fixture.seedEmployee({
				organizationId,
				engagementKind: "contractor",
			});
			await expect(request(contractor, { action: "add", value: LENA })).rejects.toMatchObject({
				code: "external_contractor",
			});
		});

		it("an open child request of someone who has since become one can only be rejected or withdrawn", async () => {
			const lena = await record(worker, LENA);
			const addition = await request(worker, { action: "add", value: BEN });
			const removal = await request(worker, { action: "remove", childId: lena, reason: "Twice" });
			await convert(worker, "contractor", "2026-11-01");

			await expect(decide(admin, addition.requestId, "approve")).rejects.toMatchObject({
				code: "external_contractor",
			});
			await expect(decide(admin, addition.requestId, "reject", "Contractor now")).resolves.toEqual({
				status: "rejected",
			});
			await expect(withdraw(worker, removal.requestId)).resolves.toEqual({ status: "withdrawn" });
			expect(
				(await ownRequests(worker)).map((own) => [own.part, own.status, own.proposed]).toSorted(),
			).toEqual([
				["child", "rejected", null],
				["child", "withdrawn", null],
			]);
		});

		it("hides the reason of their child requests once they are one, keeping the request to withdraw", async () => {
			const lena = await record(worker, LENA);
			const removal = await request(worker, {
				action: "remove",
				childId: lena,
				reason: "Lena lives with her father",
			});
			await convert(worker, "contractor", "2026-11-01");

			expect(await ownRequests(worker)).toEqual([
				expect.objectContaining({
					id: removal.requestId,
					status: "open",
					reason: null,
					child: null,
					proposed: null,
					externalContractor: true,
				}),
			]);
			expect(JSON.stringify(await ownRequests(worker))).not.toContain("father");
			await expect(withdraw(worker, removal.requestId)).resolves.toEqual({ status: "withdrawn" });
		});

		it("hides the decision reason of their child requests while they are one, in their own list and My requests", async () => {
			const { requestId } = await request(worker, { action: "add", value: LENA });
			await decide(admin, requestId, "reject", "Lena is already recorded on her mother");

			async function decisionReasons() {
				const own = (await ownRequests(worker)).find((candidate) => candidate.id === requestId);
				const mine = await getSelfServiceRequests({
					employeeId: worker.employeeId,
					organizationId,
					userId: worker.userId,
					sources: ["personal_details_change"],
					timeZone: "Europe/Berlin",
				});
				const listed = mine.items.find((item) => item.sourceId === requestId);
				return { own: own?.decisionReason, listed: listed?.decisionReason };
			}

			const reason = "Lena is already recorded on her mother";
			expect(await decisionReasons()).toEqual({ own: reason, listed: reason });

			await convert(worker, "contractor", "2026-11-01");
			expect(await decisionReasons()).toEqual({ own: null, listed: null });

			await convert(worker, "employee", "2026-11-15");
			expect(await decisionReasons()).toEqual({ own: reason, listed: reason });
		});
	});

	describe("the approval inbox", () => {
		async function inboxOf(viewer: SeededEmployee) {
			const list = await getApprovalInboxListFromSources({
				sources: [],
				params: { approverId: viewer.employeeId, organizationId },
				canonicalReads: CANONICAL_INBOX_READS,
				now: new Date("2026-11-28T10:00:00Z"),
			});
			return list.items.filter((item) => item.type === "personal_details_change_request");
		}

		async function shownTo(viewer: SeededEmployee, title: string) {
			const item = (await inboxOf(viewer)).find((candidate) => candidate.summary.title === title);
			if (!item) throw new Error(`Missing inbox item ${title}`);
			const detail = await getApprovalInboxDetail({
				approvalId: item.id,
				organizationId,
				approverId: viewer.employeeId,
			});
			return { item, text: JSON.stringify([item, detail]) };
		}

		it("shows the asked child of an addition", async () => {
			await request(worker, { action: "add", value: LENA, reason: "Born in April" });

			const { item, text } = await shownTo(admin, "Add a child");
			for (const value of [
				"Lena",
				"Mustermann",
				'"date":"2019-04-03"',
				"Female",
				"Born in April",
			]) {
				expect(text).toContain(value);
			}
			expect(text).not.toContain("Valid from");
			expect(item.capabilities).toMatchObject({ canApprove: true, canReject: true });
		});

		it("shows a correction's child before and after, with only the asked fields changed", async () => {
			const lena = await record(worker, LENA);
			await request(worker, {
				action: "correct",
				childId: lena,
				changes: { ...LENA, firstName: "Lenna" },
			});

			const { item } = await shownTo(admin, "Correct a child");
			expect(item.summary.detail).toBe(
				"Lena Mustermann · 2019-04-03 → Lenna Mustermann · 2019-04-03",
			);
		});

		it("gives the date of birth in the one-line change as a calendar day, for the viewer's language", async () => {
			const lena = await record(worker, LENA);
			await request(worker, {
				action: "correct",
				childId: lena,
				changes: { ...LENA, firstName: "Lenna" },
			});

			const { item } = await shownTo(admin, "Correct a child");
			const line = (name: string) => ({
				key: "approvals:approvals.personalDetailsChange.child.line",
				fallback: "{name} · {dateOfBirth}",
				params: { name, dateOfBirth: { kind: "plain_date", date: "2019-04-03" } },
			});
			expect(item.summary.localized?.detail?.params).toEqual({
				current: line("Lena Mustermann"),
				requested: line("Lenna Mustermann"),
			});
		});

		it("shows a removal's child and reason, and lets a removed child's request only be rejected", async () => {
			const lena = await record(worker, LENA);
			await request(worker, { action: "remove", childId: lena, reason: "Entered twice" });
			const before = await shownTo(admin, "Remove a child");
			expect(before.text).toContain("Lena Mustermann");
			expect(before.text).toContain("Entered twice");
			expect(before.item.capabilities).toMatchObject({ canApprove: true });

			await removeChild(
				{
					organizationId,
					actorUserId: admin.userId,
					employeeId: worker.employeeId,
					childId: lena,
					reason: "duplicate",
				},
				{ clock },
			);
			const after = await shownTo(admin, "Remove a child");
			expect(after.text).toContain("Lena Mustermann");
			expect(after.text).toContain("removed since the request was made");
			expect(after.item.capabilities).toMatchObject({ canApprove: false, canReject: true });
		});

		it("shows no child of someone who has since become an External Contractor, and only lets it be rejected", async () => {
			await request(worker, { action: "add", value: LENA });
			await convert(worker, "contractor", "2026-11-01");

			const { item, text } = await shownTo(admin, "Add a child");
			expect(text).not.toContain("Lena");
			expect(item.capabilities).toMatchObject({ canApprove: false, canReject: true });
		});

		it("shows no reason of a child request of someone who has since become an External Contractor", async () => {
			const lena = await record(worker, LENA);
			await request(worker, {
				action: "remove",
				childId: lena,
				reason: "Lena lives with her father",
			});
			await convert(worker, "contractor", "2026-11-01");

			const { item, text } = await shownTo(admin, "Remove a child");
			expect(text).not.toContain("father");
			expect(text).not.toContain("Lena");
			expect(item.capabilities).toMatchObject({ canApprove: false, canReject: true });
		});

		it("decides from the inbox: approval adds the child", async () => {
			await request(worker, { action: "add", value: BEN });
			const { item } = await shownTo(admin, "Add a child");

			await approveApprovalInboxItem({
				approvalId: item.id,
				organizationId,
				actorEmployeeId: admin.employeeId,
			});

			expect((await childrenOf(worker))?.map((child) => child.firstName)).toEqual(["Ben"]);
		});
	});

	it("lists the employee's child requests in My requests by action, without the child", async () => {
		const lena = await record(worker, LENA);
		const added = await request(worker, { action: "add", value: BEN });
		const removal = await request(worker, { action: "remove", childId: lena, reason: "Twice" });

		const mine = await getSelfServiceRequests({
			employeeId: worker.employeeId,
			organizationId,
			userId: worker.userId,
			sources: ["personal_details_change"],
			timeZone: "Europe/Berlin",
		});

		expect(mine.sourceErrors).toEqual([]);
		expect(
			mine.items.map((item) => [item.sourceId, item.status, item.title, item.details]).toSorted(),
		).toEqual(
			[
				[
					added.requestId,
					"pending",
					"Request to add a child",
					{ kind: "personal_details_change", part: "child", validFrom: null, action: "add" },
				],
				[
					removal.requestId,
					"pending",
					"Request to remove a child",
					{ kind: "personal_details_change", part: "child", validFrom: null, action: "remove" },
				],
			].toSorted(),
		);
		const text = JSON.stringify(mine);
		for (const value of ["Lena", "Ben", "2019-04-03", "Twice"]) expect(text).not.toContain(value);
	});

	describe("the employee is told, and the audit log records", () => {
		async function notificationsOf(employee: SeededEmployee) {
			const { rows } = await fixture.pool.query<{ type: string; title: string; message: string }>(
				`select type, title, message from notification
				 where user_id = $1 and organization_id = $2 order by created_at, type`,
				[employee.userId, organizationId],
			);
			return rows;
		}

		async function auditOf(employee: SeededEmployee) {
			const { rows } = await fixture.pool.query<{
				action: string;
				performed_by: string;
				metadata: string | null;
				changes: string | null;
			}>(
				`select action, performed_by, metadata, changes from audit_log
				 where organization_id = $1 and employee_id = $2 and action like 'personal_details.request%'
				 order by timestamp, action desc`,
				[organizationId, employee.employeeId],
			);
			return rows.map((row) => ({
				action: row.action,
				performedBy: row.performed_by,
				changes: row.changes,
				metadata: row.metadata ? JSON.parse(row.metadata) : null,
			}));
		}

		it("of each applied request, while deciders hear of it, all naming no child, no date of birth and no reason", async () => {
			const lena = await record(worker, LENA);
			const added = await request(worker, { action: "add", value: BEN, reason: "Ben was born" });
			const corrected = await request(worker, {
				action: "correct",
				childId: lena,
				changes: { ...LENA, dateOfBirth: "2019-04-30" },
			});
			const rejected = await request(worker, { action: "add", value: MAX });
			await decide(admin, added.requestId, "approve");
			await decide(admin, corrected.requestId, "approve");
			await decide(admin, rejected.requestId, "reject", "Send Max's birth certificate");
			const removed = await request(worker, {
				action: "remove",
				childId: lena,
				reason: "Lena lives with her father",
			});
			await decide(admin, removed.requestId, "approve");

			const told = await notificationsOf(worker);
			expect(told.filter((row) => row.type === "personal_details_changed")).toHaveLength(4);
			expect(
				told.filter((row) => row.type !== "personal_details_changed").map((row) => row.title),
			).toEqual([
				"Child addition approved",
				"Child correction approved",
				"Child addition rejected",
				"Child removal approved",
			]);
			const deciders = await notificationsOf(admin);
			expect(deciders.map((row) => row.title)).toEqual([
				"Child addition awaiting approval",
				"Child correction awaiting approval",
				"Child addition awaiting approval",
				"Child removal awaiting approval",
			]);
			const audit = await auditOf(worker);
			expect(audit.map((entry) => [entry.action, entry.metadata])).toEqual([
				[
					"personal_details.request_submitted",
					{ part: "child", action: "add", requestId: added.requestId },
				],
				[
					"personal_details.request_submitted",
					{ part: "child", action: "correct", childId: lena, requestId: corrected.requestId },
				],
				[
					"personal_details.request_submitted",
					{ part: "child", action: "add", requestId: rejected.requestId },
				],
				[
					"personal_details.request_approved",
					{
						part: "child",
						action: "add",
						childId: expect.any(String),
						requestId: added.requestId,
						selfApproved: false,
					},
				],
				[
					"personal_details.request_approved",
					{
						part: "child",
						action: "correct",
						childId: lena,
						requestId: corrected.requestId,
						selfApproved: false,
					},
				],
				[
					"personal_details.request_rejected",
					{ part: "child", action: "add", requestId: rejected.requestId },
				],
				[
					"personal_details.request_submitted",
					{ part: "child", action: "remove", childId: lena, requestId: removed.requestId },
				],
				[
					"personal_details.request_approved",
					{
						part: "child",
						action: "remove",
						childId: lena,
						requestId: removed.requestId,
						selfApproved: false,
					},
				],
			]);
			expect(audit.every((entry) => entry.changes === null)).toBe(true);
			const emails = vi.mocked(sendEmail).mock.calls.map(([message]) => message);
			const text = JSON.stringify([told, deciders, audit, emails]);
			for (const value of [
				"Lena",
				"Mustermann",
				"2019-04-03",
				"2019-04-30",
				"Ben",
				"2023-08-15",
				"Max",
				"father",
				"certificate",
			]) {
				expect(text).not.toContain(value);
			}
		});
	});
});
