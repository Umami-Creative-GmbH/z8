import { and, asc, eq, inArray, ne } from "drizzle-orm";
import {
	drivingAuthorization,
	drivingAuthorizationEvent,
	drivingLicenceCheck,
	drivingLicenceSubject,
} from "@/db/schema/driving-licence-checks";
import { drivingLicenceDeclaredClasses } from "@/db/schema/driving-licence-declared-classes";
import { drivingLicenceSupplement } from "@/db/schema/driving-licence-history";
import { drivingImpedimentReport } from "@/db/schema/driving-licence-impediments";
import { drivingLicenceIntendedDriverAssignment } from "@/db/schema/driving-licence-intended-drivers";
import { drivingLicencePolicyRevision } from "@/db/schema/driving-licence-policy";
import { drivingLicenceReminderDelivery } from "@/db/schema/driving-licence-reminders";
import { drivingLicenceHold, drivingLicenceRetention } from "@/db/schema/driving-licence-retention";
import { drivingLicenceTask } from "@/db/schema/driving-licence-tasks";
import { drivingLicenceVerifierGrant } from "@/db/schema/driving-licence-verifiers";
import { type PersonalDataCollector, tablePart } from "../collector";
import { actorNameLookup, instantText, loadSubjectEmployee } from "../values";
import { drivingLicenceFieldGuide } from "./driving-licence-fields";

/** Read-only personal data collection, independent of live verifier privileges or active employment.
 * The pipeline enforces employee/admin access and the former-employee route before collection.
 * Other employees' check contents are never included merely because the subject verified them.
 */
export const drivingLicenceCollector: PersonalDataCollector = {
	category: "driving_licence",
	fields: drivingLicenceFieldGuide,
	async collect(database, scope) {
		await loadSubjectEmployee(database, scope);
		const { organizationId, employeeId } = scope;
		// Independent read-only queries on the shared pool, not one transaction.
		const [
			checks,
			supplements,
			events,
			authorizations,
			intendedDriverAssignments,
			suspension,
			reports,
			grants,
			performed,
			authored,
			retention,
			holds,
			tasks,
			completedTasks,
			deliveries,
			declared,
		] = await Promise.all([
			database
				.select()
				.from(drivingLicenceCheck)
				.where(
					and(
						eq(drivingLicenceCheck.organizationId, organizationId),
						eq(drivingLicenceCheck.employeeId, employeeId),
					),
				)
				.orderBy(asc(drivingLicenceCheck.controlledAt)),
			database
				.select()
				.from(drivingLicenceSupplement)
				.where(
					and(
						eq(drivingLicenceSupplement.organizationId, organizationId),
						eq(drivingLicenceSupplement.employeeId, employeeId),
					),
				)
				.orderBy(asc(drivingLicenceSupplement.recordedAt)),
			database
				.select()
				.from(drivingAuthorizationEvent)
				.where(
					and(
						eq(drivingAuthorizationEvent.organizationId, organizationId),
						eq(drivingAuthorizationEvent.employeeId, employeeId),
					),
				)
				.orderBy(asc(drivingAuthorizationEvent.effectiveAt)),
			database
				.select()
				.from(drivingAuthorization)
				.where(
					and(
						eq(drivingAuthorization.organizationId, organizationId),
						eq(drivingAuthorization.employeeId, employeeId),
					),
				),
			// Only the subject's own employee-level assignment is their personal data; organization and
			// team assignments concern everyone they reach.
			database
				.select()
				.from(drivingLicenceIntendedDriverAssignment)
				.where(
					and(
						eq(drivingLicenceIntendedDriverAssignment.organizationId, organizationId),
						eq(drivingLicenceIntendedDriverAssignment.employeeId, employeeId),
					),
				),
			database
				.select()
				.from(drivingLicenceSubject)
				.where(
					and(
						eq(drivingLicenceSubject.organizationId, organizationId),
						eq(drivingLicenceSubject.employeeId, employeeId),
					),
				),
			database
				.select()
				.from(drivingImpedimentReport)
				.where(
					and(
						eq(drivingImpedimentReport.organizationId, organizationId),
						eq(drivingImpedimentReport.employeeId, employeeId),
					),
				)
				.orderBy(asc(drivingImpedimentReport.reportedAt)),
			database
				.select()
				.from(drivingLicenceVerifierGrant)
				.where(
					and(
						eq(drivingLicenceVerifierGrant.organizationId, organizationId),
						eq(drivingLicenceVerifierGrant.verifierEmployeeId, employeeId),
					),
				),
			database
				.select({
					id: drivingLicenceCheck.id,
					employeeId: drivingLicenceCheck.employeeId,
					controlledAt: drivingLicenceCheck.controlledAt,
				})
				.from(drivingLicenceCheck)
				.where(
					and(
						eq(drivingLicenceCheck.organizationId, organizationId),
						eq(drivingLicenceCheck.verifierEmployeeId, employeeId),
						ne(drivingLicenceCheck.employeeId, employeeId),
					),
				),
			database
				.select({
					id: drivingLicenceSupplement.id,
					employeeId: drivingLicenceSupplement.employeeId,
					checkId: drivingLicenceSupplement.checkId,
					recordedAt: drivingLicenceSupplement.recordedAt,
					reason: drivingLicenceSupplement.reason,
				})
				.from(drivingLicenceSupplement)
				.where(
					and(
						eq(drivingLicenceSupplement.organizationId, organizationId),
						eq(drivingLicenceSupplement.authorEmployeeId, employeeId),
						ne(drivingLicenceSupplement.employeeId, employeeId),
					),
				),
			database
				.select({
					checkId: drivingLicenceRetention.checkId,
					retentionStartedAt: drivingLicenceRetention.retentionStartedAt,
				})
				.from(drivingLicenceRetention)
				.innerJoin(
					drivingLicenceCheck,
					and(
						eq(drivingLicenceCheck.id, drivingLicenceRetention.checkId),
						eq(drivingLicenceCheck.organizationId, organizationId),
						eq(drivingLicenceCheck.employeeId, employeeId),
					),
				)
				.where(eq(drivingLicenceRetention.organizationId, organizationId)),
			database
				.select({ hold: drivingLicenceHold })
				.from(drivingLicenceHold)
				.innerJoin(
					drivingLicenceCheck,
					and(
						eq(drivingLicenceCheck.id, drivingLicenceHold.checkId),
						eq(drivingLicenceCheck.organizationId, organizationId),
						eq(drivingLicenceCheck.employeeId, employeeId),
					),
				)
				.where(eq(drivingLicenceHold.organizationId, organizationId))
				.orderBy(asc(drivingLicenceHold.placedAt)),
			database
				.select()
				.from(drivingLicenceTask)
				.where(
					and(
						eq(drivingLicenceTask.organizationId, organizationId),
						eq(drivingLicenceTask.employeeId, employeeId),
					),
				)
				.orderBy(asc(drivingLicenceTask.createdAt)),
			database
				.select({
					id: drivingLicenceTask.id,
					employeeId: drivingLicenceTask.employeeId,
					kind: drivingLicenceTask.kind,
					completedAt: drivingLicenceTask.completedAt,
				})
				.from(drivingLicenceTask)
				.where(
					and(
						eq(drivingLicenceTask.organizationId, organizationId),
						eq(drivingLicenceTask.completedBy, scope.userId),
						ne(drivingLicenceTask.employeeId, employeeId),
					),
				),
			database
				.select()
				.from(drivingLicenceReminderDelivery)
				.where(
					and(
						eq(drivingLicenceReminderDelivery.organizationId, organizationId),
						eq(drivingLicenceReminderDelivery.employeeId, employeeId),
					),
				)
				.orderBy(asc(drivingLicenceReminderDelivery.createdAt)),
			database
				.select()
				.from(drivingLicenceDeclaredClasses)
				.where(
					and(
						eq(drivingLicenceDeclaredClasses.organizationId, organizationId),
						eq(drivingLicenceDeclaredClasses.employeeId, employeeId),
					),
				),
		]);
		const versions = new Set(checks.map((c) => c.policyVersion));
		for (const event of events)
			if (event.reason?.startsWith("policy_version:")) {
				const version = Number(event.reason.slice("policy_version:".length));
				if (Number.isSafeInteger(version)) versions.add(version);
			}
		const policies = versions.size
			? await database
					.select()
					.from(drivingLicencePolicyRevision)
					.where(
						and(
							eq(drivingLicencePolicyRevision.organizationId, organizationId),
							inArray(drivingLicencePolicyRevision.version, [...versions]),
						),
					)
					.orderBy(asc(drivingLicencePolicyRevision.version))
			: [];
		const name = await actorNameLookup(database, organizationId, [
			...holds.flatMap(({ hold }) => [hold.placedBy, hold.releasedBy]),
			...tasks.map((t) => t.completedBy),
			...deliveries.map((d) => d.recipientUserId),
			...events.map((e) => e.actorUserId),
			...reports.flatMap((r) => [r.reporterUserId, r.resolvedByUserId]),
			...policies.map((p) => p.changedBy),
			...intendedDriverAssignments.flatMap((a) => [a.createdBy, a.updatedBy]),
			...grants.flatMap((g) => [g.grantedBy, g.revokedBy]),
		]);
		return {
			category: "driving_licence",
			parts: [
				tablePart(
					"retention",
					["check_id", "retention_started_at"],
					retention.map((r) => ({
						check_id: r.checkId,
						retention_started_at: instantText(r.retentionStartedAt),
					})),
				),
				tablePart(
					"legal_holds",
					[
						"id",
						"check_id",
						"case_reference",
						"preservation_reason",
						"placed_at",
						"placed_by",
						"released_at",
						"released_by",
						"release_reason",
					],
					holds.map(({ hold: h }) => ({
						id: h.id,
						check_id: h.checkId,
						case_reference: h.caseReference,
						preservation_reason: h.preservationReason,
						placed_at: instantText(h.placedAt),
						placed_by: name(h.placedBy),
						released_at: instantText(h.releasedAt),
						released_by: name(h.releasedBy),
						release_reason: h.releaseReason,
					})),
				),
				tablePart(
					"reminder_tasks",
					[
						"id",
						"employment_period_id",
						"occasion_key",
						"kind",
						"state",
						"created_at",
						"completed_at",
						"completed_by",
					],
					tasks.map((t) => ({
						id: t.id,
						employment_period_id: t.employmentPeriodId,
						occasion_key: t.occasionKey,
						kind: t.kind,
						state: t.state,
						created_at: instantText(t.createdAt),
						completed_at: instantText(t.completedAt),
						completed_by: name(t.completedBy),
					})),
				),
				tablePart(
					"reminder_tasks_completed",
					["id", "employee_id", "kind", "completed_at"],
					completedTasks.map((t) => ({
						id: t.id,
						employee_id: t.employeeId,
						kind: t.kind,
						completed_at: instantText(t.completedAt),
					})),
				),
				tablePart(
					"reminder_deliveries",
					[
						"id",
						"employment_period_id",
						"occasion_key",
						"recipient_name",
						"notification_id",
						"email_state",
						"created_at",
						"emailed_at",
					],
					deliveries.map((d) => ({
						id: d.id,
						employment_period_id: d.employmentPeriodId,
						occasion_key: d.occasionKey,
						recipient_name: name(d.recipientUserId),
						notification_id: d.notificationId,
						email_state: d.emailState,
						created_at: instantText(d.createdAt),
						emailed_at: instantText(d.emailedAt),
					})),
				),
				tablePart(
					"checks",
					[
						"id",
						"employment_period_id",
						"controlled_at",
						"verifier_name",
						"document_issued_on",
						"document_expires_on",
						"original_inspected",
						"identity_confirmed",
						"employee_declaration",
						"declaration_text",
						"verifier_confirmed",
						"failure_scope",
						"policy_version",
						"interval_months",
						"deadline_timezone",
					],
					checks.map((c) => ({
						id: c.id,
						employment_period_id: c.employmentPeriodId,
						controlled_at: instantText(c.controlledAt),
						verifier_name: c.verifierName,
						document_issued_on: c.documentIssuedOn,
						document_expires_on: c.documentExpiresOn,
						original_inspected: c.originalInspected,
						identity_confirmed: c.identityConfirmed,
						employee_declaration: c.employeeDeclaration,
						declaration_text: c.declarationText,
						verifier_confirmed: c.verifierConfirmed,
						failure_scope: c.failureScope,
						policy_version: c.policyVersion,
						interval_months: c.intervalMonths,
						deadline_timezone: c.deadlineTimezone,
					})),
				),
				tablePart(
					"declared_classes",
					[
						"declared_class_code",
						"declared_class_expiry_date",
						"declared_document_expires_on",
						"declared_at",
					],
					declared.flatMap((d) =>
						d.classes.map((entry) => ({
							declared_class_code: entry.code,
							declared_class_expiry_date: entry.expiryDate,
							declared_document_expires_on: d.documentExpiresOn,
							declared_at: instantText(d.updatedAt),
						})),
					),
				),
				tablePart(
					"checked_classes",
					["check_id", "class_code", "result", "expiry_date", "restrictions"],
					checks.flatMap((c) =>
						c.classes.map((v) => ({
							check_id: c.id,
							class_code: v.code,
							result: v.result,
							expiry_date: v.expiryDate,
							restrictions: v.restrictions,
						})),
					),
				),
				tablePart(
					"supplements",
					[
						"id",
						"check_id",
						"recorded_at",
						"author_name",
						"reason",
						"field",
						"class_code",
						"value",
					],
					supplements.map((s) => ({
						id: s.id,
						check_id: s.checkId,
						recorded_at: instantText(s.recordedAt),
						author_name: s.authorName,
						reason: s.reason,
						field: s.correction.field,
						class_code: "classCode" in s.correction ? s.correction.classCode : null,
						value: s.correction.value,
					})),
				),
				tablePart(
					"authorization_events",
					[
						"id",
						"employment_period_id",
						"class_code",
						"check_id",
						"kind",
						"reason",
						"effective_at",
						"recorded_at",
						"actor_name",
					],
					events.map((e) => ({
						id: e.id,
						employment_period_id: e.employmentPeriodId,
						class_code: e.classCode,
						check_id: e.checkId,
						kind: e.kind,
						reason: e.reason,
						effective_at: instantText(e.effectiveAt),
						recorded_at: instantText(e.recordedAt),
						actor_name: name(e.actorUserId),
					})),
				),
				tablePart(
					"authorizations",
					[
						"id",
						"employment_period_id",
						"class_code",
						"check_id",
						"last_successful_at",
						"routine_valid_through",
						"document_valid_through",
						"class_valid_through",
						"valid_through",
						"deadline_timezone",
						"expires_at",
						"restrictions",
						"state",
						"reason",
						"suspended_at",
					],
					authorizations.map((a) => ({
						id: a.id,
						employment_period_id: a.employmentPeriodId,
						class_code: a.classCode,
						check_id: a.supportingCheckId,
						last_successful_at: instantText(a.lastSuccessfulAt),
						routine_valid_through: a.routineValidThrough,
						document_valid_through: a.documentValidThrough,
						class_valid_through: a.classValidThrough,
						valid_through: a.validThrough,
						deadline_timezone: a.deadlineTimezone,
						expires_at: instantText(a.expiresAt),
						restrictions: a.restrictions,
						state: a.state,
						reason: a.suspensionReason,
						suspended_at: instantText(a.suspendedAt),
					})),
				),
				tablePart(
					"impediment_reports",
					[
						"id",
						"employment_period_id",
						"scope",
						"reported_at",
						"reporter_name",
						"resolved_at",
						"retention_started_at",
						"resolved_by",
						"check_id",
					],
					reports.map((r) => ({
						id: r.id,
						employment_period_id: r.employmentPeriodId,
						scope: r.scope,
						reported_at: instantText(r.reportedAt),
						reporter_name: name(r.reporterUserId),
						resolved_at: instantText(r.resolvedAt),
						retention_started_at: instantText(r.retentionStartedAt),
						resolved_by: name(r.resolvedByUserId),
						check_id: r.resolutionCheckId,
					})),
				),
				tablePart(
					"intended_driver_assignment",
					["id", "required", "assigned_at", "assigned_by", "updated_at", "updated_by"],
					intendedDriverAssignments.map((a) => ({
						id: a.id,
						required: a.required,
						assigned_at: instantText(a.createdAt),
						assigned_by: name(a.createdBy),
						updated_at: instantText(a.updatedAt),
						updated_by: name(a.updatedBy),
					})),
				),
				tablePart(
					"suspension",
					["employment_period_id", "kind", "suspended_at", "check_id"],
					suspension.map((s) => ({
						employment_period_id: s.employmentPeriodId,
						kind: s.suspensionKind,
						suspended_at: instantText(s.suspendedAt),
						check_id: s.sourceCheckId,
					})),
				),
				tablePart(
					"verifier_grants",
					[
						"id",
						"employment_period_id",
						"scope",
						"team_ids",
						"employee_ids",
						"granted_at",
						"granted_by",
						"expires_at",
						"revoked_at",
						"revoked_by",
					],
					grants.map((g) => ({
						id: g.id,
						employment_period_id: g.employmentPeriodId,
						scope: g.scope,
						team_ids: JSON.stringify(g.teamIds),
						employee_ids: JSON.stringify(g.employeeIds),
						granted_at: instantText(g.grantedAt),
						granted_by: name(g.grantedBy),
						expires_at: instantText(g.expiresAt),
						revoked_at: instantText(g.revokedAt),
						revoked_by: name(g.revokedBy),
					})),
				),
				tablePart(
					"checks_performed",
					["id", "employee_id", "controlled_at"],
					performed.map((c) => ({
						id: c.id,
						employee_id: c.employeeId,
						controlled_at: instantText(c.controlledAt),
					})),
				),
				tablePart(
					"supplements_authored",
					["id", "employee_id", "check_id", "recorded_at", "reason"],
					authored.map((s) => ({
						id: s.id,
						employee_id: s.employeeId,
						check_id: s.checkId,
						recorded_at: instantText(s.recordedAt),
						reason: s.reason,
					})),
				),
				tablePart(
					"policies",
					[
						"policy_version",
						"enabled",
						"interval_months",
						"deadline_timezone",
						"reminder_lead_days",
						"retention_months",
						"retention_justification",
						"changed_at",
						"actor_name",
					],
					policies.map((p) => ({
						policy_version: p.version,
						enabled: p.policy.enabled,
						interval_months: p.policy.intervalMonths,
						deadline_timezone: p.policy.timezone,
						reminder_lead_days: JSON.stringify(p.policy.reminderLeadDays),
						retention_months: p.policy.retentionMonths,
						retention_justification: p.policy.retentionJustification,
						changed_at: instantText(p.changedAt),
						actor_name: name(p.changedBy),
					})),
				),
			],
		};
	},
};
