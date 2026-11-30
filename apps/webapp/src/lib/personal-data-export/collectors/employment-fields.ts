/**
 * The README's explanation of every part and field of the Employment
 * category (#811, #1172), withheld parts included: the README shows only the
 * parts in the archive, so an employee export never mentions them. See
 * "Field guide" in `../collector.ts`.
 */

import {
	commonFieldExplanations,
	type PersonalDataFieldGuide,
	type PersonalDataPartGuide,
} from "../collector";
import type { ReadmeTranslate } from "../readme";

export const employmentFieldGuide: PersonalDataFieldGuide = (t) => {
	const common = (...names: Parameters<typeof commonFieldExplanations>[1]) =>
		commonFieldExplanations(t, names);
	const team = () =>
		t("personalDataExport.readme.fields.employment.shared.team", "The team's name.");
	const project = () =>
		t("personalDataExport.readme.fields.employment.shared.project", "The project's name.");
	const assignmentType = () =>
		t(
			"personalDataExport.readme.fields.employment.shared.assignmentType",
			"How it reaches you: assigned to you (employee), to your team (team) or to the whole organization (organization).",
		);
	const primary = () =>
		t(
			"personalDataExport.readme.fields.employment.shared.primary",
			"Whether it is your primary one.",
		);

	return {
		employee: {
			summary: t(
				"personalDataExport.readme.fields.employment.employee.summary",
				"Your employee record in this organization and your user account's name.",
			),
			fields: {
				...common("id", "created_at", "updated_at"),
				user_id: t(
					"personalDataExport.readme.fields.employment.employee.userId",
					"The ID of your user account.",
				),
				user_name: t(
					"personalDataExport.readme.fields.employment.employee.userName",
					"The name of your user account.",
				),
				user_first_name: t(
					"personalDataExport.readme.fields.employment.employee.userFirstName",
					"The first name of your user account.",
				),
				user_last_name: t(
					"personalDataExport.readme.fields.employment.employee.userLastName",
					"The last name of your user account.",
				),
				email: t(
					"personalDataExport.readme.fields.employment.employee.email",
					"The email address of your user account.",
				),
				first_name: t(
					"personalDataExport.readme.fields.employment.employee.firstName",
					"Your first name in your employee record.",
				),
				last_name: t(
					"personalDataExport.readme.fields.employment.employee.lastName",
					"Your last name in your employee record.",
				),
				gender: t("personalDataExport.readme.fields.employment.employee.gender", "Your gender."),
				pronouns: t(
					"personalDataExport.readme.fields.employment.employee.pronouns",
					"Your pronouns.",
				),
				birthday: t(
					"personalDataExport.readme.fields.employment.employee.birthday",
					"Your birthday (YYYY-MM-DD).",
				),
				organization: t(
					"personalDataExport.readme.fields.employment.employee.organization",
					"The organization's name.",
				),
				role: t(
					"personalDataExport.readme.fields.employment.employee.role",
					"Your role in the app: admin, manager or employee.",
				),
				personnel_number: t(
					"personalDataExport.readme.fields.employment.employee.personnelNumber",
					"Your personnel number.",
				),
				position: t(
					"personalDataExport.readme.fields.employment.employee.position",
					"Your position or job title.",
				),
				primary_team: t(
					"personalDataExport.readme.fields.employment.employee.primaryTeam",
					"Your primary team.",
				),
				contract_type: t(
					"personalDataExport.readme.fields.employment.employee.contractType",
					"Your contract type.",
				),
				engagement_kind: t(
					"personalDataExport.readme.fields.employment.employee.engagementKind",
					"Whether you work for the organization as an employee (employee) or as an External Contractor (contractor) today.",
				),
				start_date: t(
					"personalDataExport.readme.fields.employment.employee.startDate",
					"When your employment started.",
				),
				end_date: t(
					"personalDataExport.readme.fields.employment.employee.endDate",
					"When your employment ended; empty while it continues.",
				),
				is_active: t(
					"personalDataExport.readme.fields.employment.employee.isActive",
					"Whether your employee record is active.",
				),
			},
		},
		employment_periods: {
			summary: t(
				"personalDataExport.readme.fields.employment.employmentPeriods.summary",
				"Each period you worked for the organization, as an employee or as an External Contractor.",
			),
			fields: {
				...common("id", "created_at", "created_by"),
				engagement_kind: t(
					"personalDataExport.readme.fields.employment.employmentPeriods.engagementKind",
					"Whether you worked in this period as an employee (employee) or as an External Contractor (contractor).",
				),
				status: t(
					"personalDataExport.readme.fields.employment.employmentPeriods.status",
					"Whether the period is open or closed.",
				),
				started_at: t(
					"personalDataExport.readme.fields.employment.employmentPeriods.startedAt",
					"When the period started.",
				),
				ended_at: t(
					"personalDataExport.readme.fields.employment.employmentPeriods.endedAt",
					"When the period ended; empty while it is open.",
				),
				start_provenance: t(
					"personalDataExport.readme.fields.employment.employmentPeriods.startProvenance",
					"Where the start comes from, for example a hire or a rehire.",
				),
			},
		},
		departures: {
			summary: t(
				"personalDataExport.readme.fields.employment.departures.summary",
				"Your departures from the organization.",
			),
			fields: {
				...common("id", "created_at", "created_by"),
				mode: t(
					"personalDataExport.readme.fields.employment.departures.mode",
					"How the departure was set up.",
				),
				status: t(
					"personalDataExport.readme.fields.employment.departures.status",
					"Where the departure stands.",
				),
				last_working_day: t(
					"personalDataExport.readme.fields.employment.departures.lastWorkingDay",
					"Your last working day (YYYY-MM-DD).",
				),
				timezone: t(
					"personalDataExport.readme.fields.employment.departures.timezone",
					"The time zone of the last working day.",
				),
				cutoff_at: t(
					"personalDataExport.readme.fields.employment.departures.cutoffAt",
					"When your access to the organization ends.",
				),
				effective_at: t(
					"personalDataExport.readme.fields.employment.departures.effectiveAt",
					"When the departure took effect.",
				),
				replacement: t(
					"personalDataExport.readme.fields.employment.departures.replacement",
					"The colleague who takes over your work.",
				),
				blocked_reason: t(
					"personalDataExport.readme.fields.employment.departures.blockedReason",
					"Why the departure could not complete, if it could not.",
				),
			},
		},
		departure_events: {
			summary: t(
				"personalDataExport.readme.fields.employment.departureEvents.summary",
				"The history of your departures: when each was scheduled, changed, canceled or took effect, and who did it.",
			),
			fields: {
				departure_id: t(
					"personalDataExport.readme.fields.employment.departureEvents.departureId",
					"The departure this event belongs to (its id in departures).",
				),
				kind: t(
					"personalDataExport.readme.fields.employment.departureEvents.kind",
					"What happened, for example departure_scheduled or departure_effective.",
				),
				revision: t(
					"personalDataExport.readme.fields.employment.departureEvents.revision",
					"The version of the departure after this event.",
				),
				occurred_at: t(
					"personalDataExport.readme.fields.employment.departureEvents.occurredAt",
					"When it happened.",
				),
				actor: t(
					"personalDataExport.readme.fields.employment.departureEvents.actor",
					"Who did it; empty when the system did.",
				),
			},
		},
		employment_terms: {
			summary: t(
				"personalDataExport.readme.fields.employment.employmentTerms.summary",
				"Your employment terms over time, with your hourly wage.",
			),
			fields: {
				...common("id", "created_at", "created_by", "updated_at", "updated_by"),
				valid_from: t(
					"personalDataExport.readme.fields.employment.employmentTerms.validFrom",
					"When these terms start to apply.",
				),
				valid_until: t(
					"personalDataExport.readme.fields.employment.employmentTerms.validUntil",
					"When these terms stop applying; empty while they apply.",
				),
				status: t(
					"personalDataExport.readme.fields.employment.employmentTerms.status",
					"Whether these terms are in force.",
				),
				contract_type: t(
					"personalDataExport.readme.fields.employment.employmentTerms.contractType",
					"Your contract type.",
				),
				weekly_contract_minutes: t(
					"personalDataExport.readme.fields.employment.employmentTerms.weeklyContractMinutes",
					"Your contractual working time per week, in minutes.",
				),
				probation_starts_on: t(
					"personalDataExport.readme.fields.employment.employmentTerms.probationStartsOn",
					"The first day of your probation (YYYY-MM-DD).",
				),
				probation_ends_on: t(
					"personalDataExport.readme.fields.employment.employmentTerms.probationEndsOn",
					"The last day of your probation (YYYY-MM-DD).",
				),
				work_model: t(
					"personalDataExport.readme.fields.employment.employmentTerms.workModel",
					"Your work model.",
				),
				work_policy: t(
					"personalDataExport.readme.fields.employment.employmentTerms.workPolicy",
					"The work policy these terms use.",
				),
				hourly_rate: t(
					"personalDataExport.readme.fields.employment.employmentTerms.hourlyRate",
					"Your hourly wage under these terms.",
				),
				currency: t(
					"personalDataExport.readme.fields.employment.employmentTerms.currency",
					"The currency of the hourly wage.",
				),
				change_reason: t(
					"personalDataExport.readme.fields.employment.employmentTerms.changeReason",
					"Why the terms were set or changed.",
				),
				review_state: t(
					"personalDataExport.readme.fields.employment.employmentTerms.reviewState",
					"Whether the terms were confirmed or still need a review.",
				),
			},
		},
		contractor_details: {
			summary: t(
				"personalDataExport.readme.fields.employment.contractorDetails.summary",
				"Your contracting details as an External Contractor.",
			),
			fields: {
				...common("created_at", "updated_at", "updated_by"),
				company_name: t(
					"personalDataExport.readme.fields.employment.contractorDetails.companyName",
					"The company you contract through.",
				),
				vat_id: t(
					"personalDataExport.readme.fields.employment.contractorDetails.vatId",
					"Your VAT ID or tax reference.",
				),
				reference_code: t(
					"personalDataExport.readme.fields.employment.contractorDetails.referenceCode",
					"The purchase order or cost-center reference your invoices are matched against.",
				),
			},
		},
		contractor_compensation_terms: {
			summary: t(
				"personalDataExport.readme.fields.employment.contractorCompensationTerms.summary",
				"Your hourly or daily rate as an External Contractor over time.",
			),
			fields: {
				...common("id", "created_at", "created_by", "updated_at", "updated_by"),
				employment_period_id: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.employmentPeriodId",
					"The period these terms belong to (its id in employment_periods).",
				),
				compensation_basis: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.compensationBasis",
					"Whether you are paid by the hour (hourly) or by the day (daily).",
				),
				rate: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.rate",
					"Your rate per hour or per day.",
				),
				currency: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.currency",
					"The currency of the rate.",
				),
				day_unit_rule: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.dayUnitRule",
					"How a day's work counts for a daily rate: any work as a full day (any_work_full_day), half or full days by a threshold (half_and_full_day), or in proportion to a standard day (prorated_by_standard_day). Empty for an hourly rate.",
				),
				half_day_threshold_minutes: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.halfDayThresholdMinutes",
					"Up to this many minutes of work a day counts as a half day; more counts as a full day.",
				),
				standard_day_minutes: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.standardDayMinutes",
					"The minutes of a standard day a day's work is measured against.",
				),
				cap_at_one_day: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.capAtOneDay",
					"Whether a day counts as at most one day, however long the work.",
				),
				effective_from: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.effectiveFrom",
					"The first day these terms apply (YYYY-MM-DD).",
				),
				effective_to: t(
					"personalDataExport.readme.fields.employment.contractorCompensationTerms.effectiveTo",
					"The first day these terms no longer apply (YYYY-MM-DD); empty while they apply.",
				),
			},
		},
		...personalDetailsFieldGuide(t),
		teams: {
			summary: t(
				"personalDataExport.readme.fields.employment.teams.summary",
				"The teams you are in now.",
			),
			fields: {
				team: team(),
				primary: primary(),
				member_since: t(
					"personalDataExport.readme.fields.employment.teams.memberSince",
					"Since when you are in the team.",
				),
				added_by: t(
					"personalDataExport.readme.fields.employment.teams.addedBy",
					"Who added you to the team.",
				),
			},
		},
		team_history: {
			summary: t(
				"personalDataExport.readme.fields.employment.teamHistory.summary",
				"Every team you were in, and when.",
			),
			fields: { team: team(), ...common("effective_from", "effective_to") },
		},
		managers: {
			summary: t("personalDataExport.readme.fields.employment.managers.summary", "Your managers."),
			fields: {
				manager: t(
					"personalDataExport.readme.fields.employment.managers.manager",
					"The manager's name.",
				),
				primary: primary(),
				...common("assigned_at", "assigned_by"),
			},
		},
		team_permissions: {
			summary: t(
				"personalDataExport.readme.fields.employment.teamPermissions.summary",
				"The team permissions you hold.",
			),
			fields: {
				team: t(
					"personalDataExport.readme.fields.employment.teamPermissions.team",
					"The team the permissions apply to; empty for every team of the organization.",
				),
				can_create_teams: t(
					"personalDataExport.readme.fields.employment.teamPermissions.canCreateTeams",
					"Whether you may create teams.",
				),
				can_manage_team_members: t(
					"personalDataExport.readme.fields.employment.teamPermissions.canManageTeamMembers",
					"Whether you may manage the team's members.",
				),
				can_manage_team_settings: t(
					"personalDataExport.readme.fields.employment.teamPermissions.canManageTeamSettings",
					"Whether you may change the team's settings.",
				),
				can_approve_team_requests: t(
					"personalDataExport.readme.fields.employment.teamPermissions.canApproveTeamRequests",
					"Whether you may approve the team's requests.",
				),
				granted_at: t(
					"personalDataExport.readme.fields.employment.teamPermissions.grantedAt",
					"When the permissions were granted.",
				),
				granted_by: t(
					"personalDataExport.readme.fields.employment.teamPermissions.grantedBy",
					"Who granted the permissions.",
				),
			},
		},
		assigned_locations: {
			summary: t(
				"personalDataExport.readme.fields.employment.assignedLocations.summary",
				"The locations you are assigned to work at.",
			),
			fields: {
				location: t(
					"personalDataExport.readme.fields.employment.assignedLocations.location",
					"The location's name.",
				),
				street: t(
					"personalDataExport.readme.fields.employment.assignedLocations.street",
					"The location's street.",
				),
				city: t(
					"personalDataExport.readme.fields.employment.assignedLocations.city",
					"The location's city.",
				),
				postal_code: t(
					"personalDataExport.readme.fields.employment.assignedLocations.postalCode",
					"The location's postal code.",
				),
				country: t(
					"personalDataExport.readme.fields.employment.assignedLocations.country",
					"The location's country.",
				),
				...common("assigned_at", "assigned_by"),
			},
		},
		location_supervision: {
			summary: t(
				"personalDataExport.readme.fields.employment.locationSupervision.summary",
				"The locations and areas you supervise.",
			),
			fields: {
				location: t(
					"personalDataExport.readme.fields.employment.locationSupervision.location",
					"The location's name.",
				),
				subarea: t(
					"personalDataExport.readme.fields.employment.locationSupervision.subarea",
					"The area within the location; empty for the whole location.",
				),
				primary: primary(),
				...common("assigned_at", "assigned_by"),
			},
		},
		skills: {
			summary: t(
				"personalDataExport.readme.fields.employment.skills.summary",
				"Your skills and qualifications.",
			),
			fields: {
				skill: t("personalDataExport.readme.fields.employment.skills.skill", "The skill's name."),
				category: t(
					"personalDataExport.readme.fields.employment.skills.category",
					"The skill's category.",
				),
				expires_on: t(
					"personalDataExport.readme.fields.employment.skills.expiresOn",
					"The day the skill expires (YYYY-MM-DD); empty if it does not expire.",
				),
				notes: t(
					"personalDataExport.readme.fields.employment.skills.notes",
					"Notes on your skill.",
				),
				...common("assigned_at", "assigned_by"),
			},
		},
		project_assignments: {
			summary: t(
				"personalDataExport.readme.fields.employment.projectAssignments.summary",
				"The projects assigned to you or your teams.",
			),
			fields: {
				project: project(),
				assignment_type: assignmentType(),
				team: team(),
				...common("assigned_at", "assigned_by"),
			},
		},
		project_assignment_history: {
			summary: t(
				"personalDataExport.readme.fields.employment.projectAssignmentHistory.summary",
				"Earlier and current project assignments, and when they applied.",
			),
			fields: {
				project: project(),
				assignment_type: assignmentType(),
				team: team(),
				...common("effective_from", "effective_to", "assigned_by"),
			},
		},
		projects_managed: {
			summary: t(
				"personalDataExport.readme.fields.employment.projectsManaged.summary",
				"The projects you manage.",
			),
			fields: { project: project(), ...common("assigned_at", "assigned_by") },
		},
		assigned_vehicles: {
			summary: t(
				"personalDataExport.readme.fields.employment.assignedVehicles.summary",
				"The organization vehicles assigned to you or your teams, which the app suggests first when you record a vehicle on your work.",
			),
			fields: {
				vehicle: t(
					"personalDataExport.readme.fields.employment.assignedVehicles.vehicle",
					"The vehicle's name.",
				),
				licence_plate: t(
					"personalDataExport.readme.fields.employment.assignedVehicles.licencePlate",
					"The vehicle's licence plate.",
				),
				archived: t(
					"personalDataExport.readme.fields.employment.assignedVehicles.archived",
					"Whether the organization has archived the vehicle, so it can no longer be picked.",
				),
				assignment_type: t(
					"personalDataExport.readme.fields.employment.assignedVehicles.assignmentType",
					"How it reaches you: assigned to you (employee) or to your team (team).",
				),
				team: team(),
				...common("assigned_at", "assigned_by"),
			},
		},
		custom_roles: {
			summary: t(
				"personalDataExport.readme.fields.employment.customRoles.summary",
				"The custom roles you hold.",
			),
			fields: {
				role: t("personalDataExport.readme.fields.employment.customRoles.role", "The role's name."),
				description: t(
					"personalDataExport.readme.fields.employment.customRoles.description",
					"The role's description.",
				),
				...common("assigned_at", "assigned_by"),
			},
		},
		groups: {
			summary: t(
				"personalDataExport.readme.fields.employment.groups.summary",
				"The employee groups you belong to.",
			),
			fields: {
				group: t("personalDataExport.readme.fields.employment.groups.group", "The group's name."),
				description: t(
					"personalDataExport.readme.fields.employment.groups.description",
					"The group's description.",
				),
				added_at: t(
					"personalDataExport.readme.fields.employment.groups.addedAt",
					"When you were added to the group.",
				),
				added_by: t(
					"personalDataExport.readme.fields.employment.groups.addedBy",
					"Who added you to the group.",
				),
			},
		},
		cost_centers: {
			summary: t(
				"personalDataExport.readme.fields.employment.costCenters.summary",
				"The cost centres your work is booked to.",
			),
			fields: {
				cost_center: t(
					"personalDataExport.readme.fields.employment.costCenters.costCenter",
					"The cost centre's name.",
				),
				code: t(
					"personalDataExport.readme.fields.employment.costCenters.code",
					"The cost centre's code.",
				),
				...common("effective_from", "effective_to"),
			},
		},
		policy_assignments: {
			summary: t(
				"personalDataExport.readme.fields.employment.policyAssignments.summary",
				"Every policy that applies to you: assigned to you, to your teams, or the organization's default.",
			),
			fields: {
				policy_kind: t(
					"personalDataExport.readme.fields.employment.policyAssignments.policyKind",
					"The kind of policy: work, vacation, holiday (a holiday preset), holiday assignment (a single holiday), holiday category, change, surcharge, work category set or position capture.",
				),
				policy: t(
					"personalDataExport.readme.fields.employment.policyAssignments.policy",
					"The policy's name; empty for position capture.",
				),
				assignment_type: assignmentType(),
				team: team(),
				priority: t(
					"personalDataExport.readme.fields.employment.policyAssignments.priority",
					"Which assignment wins when several apply: the higher number wins.",
				),
				effective_from: t(
					"personalDataExport.readme.fields.employment.policyAssignments.effectiveFrom",
					"When the assignment starts to apply.",
				),
				effective_until: t(
					"personalDataExport.readme.fields.employment.policyAssignments.effectiveUntil",
					"When the assignment stops applying; empty while it applies.",
				),
				is_active: t(
					"personalDataExport.readme.fields.employment.policyAssignments.isActive",
					"Whether the assignment is active.",
				),
				capture_enabled: t(
					"personalDataExport.readme.fields.employment.policyAssignments.captureEnabled",
					"For position capture only: whether your position is captured when you clock in or out.",
				),
				...common("assigned_at", "assigned_by"),
			},
		},
		custom_fields: {
			summary: t(
				"personalDataExport.readme.fields.employment.customFields.summary",
				"The values of the organization's own fields on your employee record.",
			),
			fields: {
				field: t(
					"personalDataExport.readme.fields.employment.customFields.field",
					"The field's name.",
				),
				type: t(
					"personalDataExport.readme.fields.employment.customFields.type",
					"The field's type, for example text, number, date or choice.",
				),
				value: t("personalDataExport.readme.fields.employment.customFields.value", "The value."),
				valid_from: t(
					"personalDataExport.readme.fields.employment.customFields.validFrom",
					"For fields with a history: the day the value applies from (YYYY-MM-DD).",
				),
				tracked: t(
					"personalDataExport.readme.fields.employment.customFields.tracked",
					"Whether the field keeps a history of its values.",
				),
				field_archived: t(
					"personalDataExport.readme.fields.employment.customFields.fieldArchived",
					"Whether the organization archived the field.",
				),
				...common("updated_at", "updated_by"),
			},
		},
		go_live_exclusions: {
			summary: t(
				"personalDataExport.readme.fields.employment.goLiveExclusions.summary",
				"Times the organization left you out of its go-live checks while setting up Z8, and why. They affect nothing else.",
			),
			fields: {
				reason: t(
					"personalDataExport.readme.fields.employment.goLiveExclusions.reason",
					"The reason an administrator gave for leaving you out.",
				),
				created_at: t(
					"personalDataExport.readme.fields.employment.goLiveExclusions.createdAt",
					"When you were left out, as a UTC instant.",
				),
				lifted_at: t(
					"personalDataExport.readme.fields.employment.goLiveExclusions.liftedAt",
					"When an administrator brought you back into the checks; empty if they didn't.",
				),
				ended_at: t(
					"personalDataExport.readme.fields.employment.goLiveExclusions.endedAt",
					"When it ended because you left the organization; empty if it didn't.",
				),
			},
		},
		// Withheld from the employee export (admin export only).
		billable_rates: {
			summary: t(
				"personalDataExport.readme.fields.employment.billableRates.summary",
				"The rates the organization bills to customers for your work.",
			),
			fields: {
				level: t(
					"personalDataExport.readme.fields.employment.billableRates.level",
					"Whether the rate applies to all your work or to one project.",
				),
				project: t(
					"personalDataExport.readme.fields.employment.billableRates.project",
					"The project the rate applies to; empty for all your work.",
				),
				hourly_rate: t(
					"personalDataExport.readme.fields.employment.billableRates.hourlyRate",
					"The billed rate per hour.",
				),
				...common("effective_from", "effective_to", "created_at", "created_by"),
				...common("updated_at", "updated_by"),
			},
		},
		cost_rates: {
			summary: t(
				"personalDataExport.readme.fields.employment.costRates.summary",
				"The internal cost of your work per hour, as the organization calculates it.",
			),
			fields: {
				hourly_rate: t(
					"personalDataExport.readme.fields.employment.costRates.hourlyRate",
					"The cost per hour.",
				),
				...common("effective_from", "effective_to", "created_at", "created_by"),
				...common("updated_at", "updated_by"),
			},
		},
		departure_tasks: {
			summary: t(
				"personalDataExport.readme.fields.employment.departureTasks.summary",
				"The tasks the app ran for your departure.",
			),
			fields: {
				...common("id", "created_at"),
				departure_id: t(
					"personalDataExport.readme.fields.employment.departureTasks.departureId",
					"The ID of the departure in departures.",
				),
				kind: t(
					"personalDataExport.readme.fields.employment.departureTasks.kind",
					"What the task does.",
				),
				status: t(
					"personalDataExport.readme.fields.employment.departureTasks.status",
					"Where the task stands.",
				),
				completed_at: t(
					"personalDataExport.readme.fields.employment.departureTasks.completedAt",
					"When the task completed.",
				),
			},
		},
		departure_reviews: {
			summary: t(
				"personalDataExport.readme.fields.employment.departureReviews.summary",
				"Records that needed a review because of your departure.",
			),
			fields: {
				...common("id", "created_at"),
				departure_id: t(
					"personalDataExport.readme.fields.employment.departureReviews.departureId",
					"The ID of the departure in departures.",
				),
				kind: t(
					"personalDataExport.readme.fields.employment.departureReviews.kind",
					"What kind of record needed the review.",
				),
				subject_id: t(
					"personalDataExport.readme.fields.employment.departureReviews.subjectId",
					"The ID of the record under review.",
				),
				status: t(
					"personalDataExport.readme.fields.employment.departureReviews.status",
					"Where the review stands.",
				),
				affected_start_at: t(
					"personalDataExport.readme.fields.employment.departureReviews.affectedStartAt",
					"The start of the time the record affects.",
				),
				affected_end_at: t(
					"personalDataExport.readme.fields.employment.departureReviews.affectedEndAt",
					"The end of the time the record affects.",
				),
				resolution: t(
					"personalDataExport.readme.fields.employment.departureReviews.resolution",
					"How the review was resolved.",
				),
				resolved_at: t(
					"personalDataExport.readme.fields.employment.departureReviews.resolvedAt",
					"When the review was resolved.",
				),
				resolved_by: t(
					"personalDataExport.readme.fields.employment.departureReviews.resolvedBy",
					"Who resolved the review.",
				),
			},
		},
	};
};

/**
 * The personal details parts (#2074): bank accounts, health insurance and the
 * change requests; home addresses, children and their requests, emergency
 * contacts and the private phone number (#2111).
 */
function personalDetailsFieldGuide(t: ReadmeTranslate): Record<string, PersonalDataPartGuide> {
	const common = (...names: Parameters<typeof commonFieldExplanations>[1]) =>
		commonFieldExplanations(t, names);
	const validFrom = () =>
		t(
			"personalDataExport.readme.fields.employment.personalDetails.validFrom",
			"The first day this entry applies (YYYY-MM-DD). It applies until the valid_from of the next entry.",
		);
	const inForce = () =>
		t(
			"personalDataExport.readme.fields.employment.personalDetails.inForce",
			"Whether this entry applied on the day the export was made.",
		);
	const ended = () =>
		t(
			"personalDataExport.readme.fields.employment.personalDetails.ended",
			"Whether this entry ended the previous one: from valid_from no value applies, so its other fields are empty.",
		);
	// A child request (#2111) has every field of a dated part's request but valid_from.
	const requestWithoutValidFrom = () => ({
		...common("id", "created_at"),
		status: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.status",
			"Where the request stands: open, approved, rejected, withdrawn (by you) or cancelled (by the app, for example when your employment ended).",
		),
		reason: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.reason",
			"The note you added to the request.",
		),
		decided_at: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.decidedAt",
			"When the request was approved, rejected, withdrawn or cancelled; empty while it is open.",
		),
		decided_by: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.decidedBy",
			"Who approved, rejected or withdrew the request; empty while it is open or when the app cancelled it.",
		),
		decision_reason: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.decisionReason",
			"The reason the person who decided the request gave; a rejection always has one.",
		),
		self_approved: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.selfApproved",
			"Whether the request was approved at once because no one else could decide it.",
		),
		approval_workflow_id: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.approvalWorkflowId",
			"The approval the request went through (its id in approvals.json, workflows).",
		),
	});
	const request = () => ({
		...requestWithoutValidFrom(),
		valid_from: t(
			"personalDataExport.readme.fields.employment.personalDetailsRequests.validFrom",
			"The first day you asked the change to apply from (YYYY-MM-DD).",
		),
	});

	return {
		bank_accounts: {
			summary: t(
				"personalDataExport.readme.fields.employment.bankAccounts.summary",
				"The bank account your salary is paid to, as recorded by the organization over time: every entry, ended and future ones included.",
			),
			fields: {
				...common("created_at", "created_by", "updated_at", "updated_by"),
				valid_from: validFrom(),
				in_force: inForce(),
				ended: ended(),
				account_holder: t(
					"personalDataExport.readme.fields.employment.bankAccounts.accountHolder",
					"The account holder's name.",
				),
				iban: t(
					"personalDataExport.readme.fields.employment.bankAccounts.iban",
					"The account's IBAN, in full, without spaces.",
				),
				bic: t(
					"personalDataExport.readme.fields.employment.bankAccounts.bic",
					"The bank's BIC, if one was recorded.",
				),
			},
		},
		health_insurances: {
			summary: t(
				"personalDataExport.readme.fields.employment.healthInsurances.summary",
				"Your health insurance as recorded by the organization over time: every entry, ended and future ones included. It is kept while you work as an External Contractor, but none applies then.",
			),
			fields: {
				...common("created_at", "created_by", "updated_at", "updated_by"),
				valid_from: validFrom(),
				in_force: inForce(),
				ended: ended(),
				kind: t(
					"personalDataExport.readme.fields.employment.healthInsurances.kind",
					"Whether you are insured statutorily (statutory) or privately (private).",
				),
				insurer_name: t(
					"personalDataExport.readme.fields.employment.healthInsurances.insurerName",
					"The insurer's name.",
				),
				betriebsnummer: t(
					"personalDataExport.readme.fields.employment.healthInsurances.betriebsnummer",
					"The statutory insurer's Betriebsnummer (company number), copied from the statutory health insurers list of the GKV-Spitzenverband when the insurer was picked; empty for a private insurer or an insurer whose name was typed.",
				),
			},
		},
		bank_account_change_requests: {
			summary: t(
				"personalDataExport.readme.fields.employment.bankAccountChangeRequests.summary",
				"Every change to your bank account you asked for, with its decision.",
			),
			fields: {
				...request(),
				original_account_holder: t(
					"personalDataExport.readme.fields.employment.bankAccountChangeRequests.originalAccountHolder",
					"The account holder of the bank account that applied on valid_from when you asked; empty when none did.",
				),
				original_iban: t(
					"personalDataExport.readme.fields.employment.bankAccountChangeRequests.originalIban",
					"The IBAN of the bank account that applied on valid_from when you asked.",
				),
				original_bic: t(
					"personalDataExport.readme.fields.employment.bankAccountChangeRequests.originalBic",
					"The BIC of the bank account that applied on valid_from when you asked.",
				),
				requested_account_holder: t(
					"personalDataExport.readme.fields.employment.bankAccountChangeRequests.requestedAccountHolder",
					"The account holder you asked for.",
				),
				requested_iban: t(
					"personalDataExport.readme.fields.employment.bankAccountChangeRequests.requestedIban",
					"The IBAN you asked for.",
				),
				requested_bic: t(
					"personalDataExport.readme.fields.employment.bankAccountChangeRequests.requestedBic",
					"The BIC you asked for, if any.",
				),
			},
		},
		health_insurance_change_requests: {
			summary: t(
				"personalDataExport.readme.fields.employment.healthInsuranceChangeRequests.summary",
				"Every change to your health insurance you asked for, with its decision.",
			),
			fields: {
				...request(),
				original_kind: t(
					"personalDataExport.readme.fields.employment.healthInsuranceChangeRequests.originalKind",
					"The kind (statutory or private) of the health insurance that applied on valid_from when you asked; empty when none did.",
				),
				original_insurer_name: t(
					"personalDataExport.readme.fields.employment.healthInsuranceChangeRequests.originalInsurerName",
					"The insurer that applied on valid_from when you asked.",
				),
				original_betriebsnummer: t(
					"personalDataExport.readme.fields.employment.healthInsuranceChangeRequests.originalBetriebsnummer",
					"That insurer's Betriebsnummer, if it was picked from the list.",
				),
				requested_kind: t(
					"personalDataExport.readme.fields.employment.healthInsuranceChangeRequests.requestedKind",
					"The kind of health insurance you asked for: statutory or private.",
				),
				requested_insurer_name: t(
					"personalDataExport.readme.fields.employment.healthInsuranceChangeRequests.requestedInsurerName",
					"The insurer you asked for.",
				),
				requested_betriebsnummer: t(
					"personalDataExport.readme.fields.employment.healthInsuranceChangeRequests.requestedBetriebsnummer",
					"The Betriebsnummer of the insurer you picked from the list; empty for a typed or private insurer.",
				),
			},
		},
		home_addresses: {
			summary: t(
				"personalDataExport.readme.fields.employment.homeAddresses.summary",
				"Your home address as recorded by the organization over time: every entry, ended and future ones included.",
			),
			fields: {
				...common("created_at", "created_by", "updated_at", "updated_by"),
				valid_from: validFrom(),
				in_force: inForce(),
				ended: ended(),
				street: t(
					"personalDataExport.readme.fields.employment.homeAddresses.street",
					"The street and house number, if recorded.",
				),
				additional_line: t(
					"personalDataExport.readme.fields.employment.homeAddresses.additionalLine",
					"An additional address line, such as c/o or a building, if recorded.",
				),
				postal_code: t(
					"personalDataExport.readme.fields.employment.homeAddresses.postalCode",
					"The postal code.",
				),
				city: t("personalDataExport.readme.fields.employment.homeAddresses.city", "The city."),
				country: t(
					"personalDataExport.readme.fields.employment.homeAddresses.country",
					"The country, as a two-letter ISO 3166-1 code (for example DE).",
				),
			},
		},
		home_address_change_requests: {
			summary: t(
				"personalDataExport.readme.fields.employment.homeAddressChangeRequests.summary",
				"Every change to your home address you asked for, with its decision.",
			),
			fields: {
				...request(),
				original_street: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.originalStreet",
					"The street and house number of the home address that applied on valid_from when you asked; empty when none did.",
				),
				original_additional_line: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.originalAdditionalLine",
					"The additional line of that home address, if it had one.",
				),
				original_postal_code: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.originalPostalCode",
					"The postal code of that home address.",
				),
				original_city: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.originalCity",
					"The city of that home address.",
				),
				original_country: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.originalCountry",
					"The country of that home address, as a two-letter ISO 3166-1 code.",
				),
				requested_street: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.requestedStreet",
					"The street and house number you asked for, if any.",
				),
				requested_additional_line: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.requestedAdditionalLine",
					"The additional line you asked for, if any.",
				),
				requested_postal_code: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.requestedPostalCode",
					"The postal code you asked for.",
				),
				requested_city: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.requestedCity",
					"The city you asked for.",
				),
				requested_country: t(
					"personalDataExport.readme.fields.employment.homeAddressChangeRequests.requestedCountry",
					"The country you asked for, as a two-letter ISO 3166-1 code.",
				),
			},
		},
		children: {
			summary: t(
				"personalDataExport.readme.fields.employment.children.summary",
				"Your children as the organization records them now. A removed child is no longer listed here; your requests below keep what they asked about. They are kept while you work as an External Contractor, though not shown in the app then.",
			),
			fields: {
				...common("created_at", "created_by", "updated_at", "updated_by"),
				id: t(
					"personalDataExport.readme.fields.employment.children.id",
					"The child's identifier; child_change_requests names it in child_id.",
				),
				first_name: t(
					"personalDataExport.readme.fields.employment.children.firstName",
					"The child's first name.",
				),
				last_name: t(
					"personalDataExport.readme.fields.employment.children.lastName",
					"The child's last name, if recorded.",
				),
				date_of_birth: t(
					"personalDataExport.readme.fields.employment.children.dateOfBirth",
					"The child's date of birth (YYYY-MM-DD).",
				),
				gender: t(
					"personalDataExport.readme.fields.employment.children.gender",
					"The child's gender (male, female or other), if recorded.",
				),
			},
		},
		child_change_requests: {
			summary: t(
				"personalDataExport.readme.fields.employment.childChangeRequests.summary",
				"Every child you asked to add, correct or remove, with its decision. Such a request has no valid-from: an approved one applies at once.",
			),
			fields: {
				...requestWithoutValidFrom(),
				action: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.action",
					"What you asked for: add a child, correct a recorded child, or remove one.",
				),
				child_id: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.childId",
					"The child a correction or removal is about, or the child an approved addition created (its id in children, while it is recorded); empty for an addition not approved.",
				),
				original_first_name: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.originalFirstName",
					"The child's first name as recorded when you asked; empty for an addition.",
				),
				original_last_name: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.originalLastName",
					"The child's last name as recorded when you asked, if one was.",
				),
				original_date_of_birth: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.originalDateOfBirth",
					"The child's date of birth as recorded when you asked (YYYY-MM-DD).",
				),
				original_gender: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.originalGender",
					"The child's gender as recorded when you asked, if one was.",
				),
				requested_first_name: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.requestedFirstName",
					"The first name you asked for; empty for a removal.",
				),
				requested_last_name: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.requestedLastName",
					"The last name you asked for, if any.",
				),
				requested_date_of_birth: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.requestedDateOfBirth",
					"The date of birth you asked for (YYYY-MM-DD); empty for a removal.",
				),
				requested_gender: t(
					"personalDataExport.readme.fields.employment.childChangeRequests.requestedGender",
					"The gender you asked for, if any.",
				),
			},
		},
		emergency_contacts: {
			summary: t(
				"personalDataExport.readme.fields.employment.emergencyContacts.summary",
				"The people to call if something happens to you at work, at most two, as you or an administrator entered them. They are deleted when your employment ends.",
			),
			fields: {
				...common("created_at", "created_by", "updated_at", "updated_by"),
				position: t(
					"personalDataExport.readme.fields.employment.emergencyContacts.position",
					"1 or 2: the order you gave your emergency contacts in.",
				),
				name: t(
					"personalDataExport.readme.fields.employment.emergencyContacts.name",
					"The contact's name.",
				),
				relationship: t(
					"personalDataExport.readme.fields.employment.emergencyContacts.relationship",
					"How the contact relates to you, for example partner or mother.",
				),
				phone_number: t(
					"personalDataExport.readme.fields.employment.emergencyContacts.phoneNumber",
					"The contact's phone number.",
				),
			},
		},
		maternity_protection_records: {
			summary: t(
				"personalDataExport.readme.fields.employment.maternityProtectionRecords.summary",
				"The maternity protection periods recorded for you, voided ones included. The organization records effective dates only, no reason and no health information.",
			),
			fields: {
				...common("created_at", "created_by"),
				record_kind: t(
					"personalDataExport.readme.fields.employment.maternityProtectionRecords.recordKind",
					"work_ban: no work may be planned for you. limits_period: working-time limits apply.",
				),
				work_ban_kind: t(
					"personalDataExport.readme.fields.employment.maternityProtectionRecords.workBanKind",
					"mandatory or waivable, for a work ban.",
				),
				starts_on: t(
					"personalDataExport.readme.fields.employment.maternityProtectionRecords.startsOn",
					"The first day of the period.",
				),
				ends_on: t(
					"personalDataExport.readme.fields.employment.maternityProtectionRecords.endsOn",
					"The last day of the period.",
				),
				voided_at: t(
					"personalDataExport.readme.fields.employment.maternityProtectionRecords.voidedAt",
					"When the record was voided, if it was. A voided record no longer applies.",
				),
				voided_by: t(
					"personalDataExport.readme.fields.employment.maternityProtectionRecords.voidedBy",
					"Who voided the record.",
				),
			},
		},
		maternity_willingness_events: {
			summary: t(
				"personalDataExport.readme.fields.employment.maternityWillingnessEvents.summary",
				"Your declarations that you are willing to work in a waivable work-ban period, and your revocations.",
			),
			fields: {
				event_kind: t(
					"personalDataExport.readme.fields.employment.maternityWillingnessEvents.eventKind",
					"declaration or revocation.",
				),
				period_starts_on: t(
					"personalDataExport.readme.fields.employment.maternityWillingnessEvents.periodStartsOn",
					"The first day of the period it is for.",
				),
				period_ends_on: t(
					"personalDataExport.readme.fields.employment.maternityWillingnessEvents.periodEndsOn",
					"The last day of the period it is for.",
				),
				effective_at: t(
					"personalDataExport.readme.fields.employment.maternityWillingnessEvents.effectiveAt",
					"From when it applies.",
				),
				provenance: t(
					"personalDataExport.readme.fields.employment.maternityWillingnessEvents.provenance",
					"employee_declaration: you entered it in Z8. org_admin_attestation: an organization admin attested it.",
				),
				recorded_at: t(
					"personalDataExport.readme.fields.employment.maternityWillingnessEvents.recordedAt",
					"When it was recorded.",
				),
				recorded_by: t(
					"personalDataExport.readme.fields.employment.maternityWillingnessEvents.recordedBy",
					"Who recorded it.",
				),
			},
		},
		maternity_evening_exceptions: {
			summary: t(
				"personalDataExport.readme.fields.employment.maternityEveningExceptions.summary",
				"The exceptions from the limit on evening work that an organization admin recorded for you, each for one piece of work.",
			),
			fields: {
				work_day: t(
					"personalDataExport.readme.fields.employment.maternityEveningExceptions.workDay",
					"The day of the work.",
				),
				willingness: t(
					"personalDataExport.readme.fields.employment.maternityEveningExceptions.willingness",
					"Whether the admin confirmed that you expressly declared your willingness.",
				),
				medical_clearance: t(
					"personalDataExport.readme.fields.employment.maternityEveningExceptions.medicalClearance",
					"Whether the admin confirmed that a medical certificate does not speak against the work.",
				),
				lone_work_risk_ruled_out: t(
					"personalDataExport.readme.fields.employment.maternityEveningExceptions.loneWork",
					"Whether the admin confirmed that working alone is no unacceptable risk for you.",
				),
				application_received_on: t(
					"personalDataExport.readme.fields.employment.maternityEveningExceptions.applicationReceivedOn",
					"The day the authority received the complete application.",
				),
				acknowledged_at: t(
					"personalDataExport.readme.fields.employment.maternityEveningExceptions.acknowledgedAt",
					"When it was recorded.",
				),
				acknowledged_by: t(
					"personalDataExport.readme.fields.employment.maternityEveningExceptions.acknowledgedBy",
					"Who recorded it.",
				),
			},
		},
		maternity_sunday_holiday_exceptions: {
			summary: t(
				"personalDataExport.readme.fields.employment.maternitySundayHolidayExceptions.summary",
				"The exceptions from the limit on Sunday and public-holiday work that an organization admin recorded for you, each for one piece of work.",
			),
			fields: {
				work_day: t(
					"personalDataExport.readme.fields.employment.maternitySundayHolidayExceptions.workDay",
					"The day of the work.",
				),
				willingness: t(
					"personalDataExport.readme.fields.employment.maternitySundayHolidayExceptions.willingness",
					"Whether the admin confirmed that you expressly declared your willingness.",
				),
				lone_work_risk_ruled_out: t(
					"personalDataExport.readme.fields.employment.maternitySundayHolidayExceptions.loneWork",
					"Whether the admin confirmed that working alone is no unacceptable risk for you.",
				),
				arbzg_ground: t(
					"personalDataExport.readme.fields.employment.maternitySundayHolidayExceptions.arbzgGround",
					"The paragraph and number of § 10 ArbZG that allows the work.",
				),
				acknowledged_at: t(
					"personalDataExport.readme.fields.employment.maternitySundayHolidayExceptions.acknowledgedAt",
					"When it was recorded.",
				),
				acknowledged_by: t(
					"personalDataExport.readme.fields.employment.maternitySundayHolidayExceptions.acknowledgedBy",
					"Who recorded it.",
				),
			},
		},
		maternity_evening_exception_endings: {
			summary: t(
				"personalDataExport.readme.fields.employment.maternityEveningEndings.summary",
				"The authority's decisions recorded for you that end such exceptions.",
			),
			fields: {
				ending_kind: t(
					"personalDataExport.readme.fields.employment.maternityEveningEndings.endingKind",
					"refusal or provisional_prohibition.",
				),
				recorded_at: t(
					"personalDataExport.readme.fields.employment.maternityEveningEndings.recordedAt",
					"When it was recorded. It applies from then on.",
				),
				recorded_by: t(
					"personalDataExport.readme.fields.employment.maternityEveningEndings.recordedBy",
					"Who recorded it.",
				),
				withdrawn_at: t(
					"personalDataExport.readme.fields.employment.maternityEveningEndings.withdrawnAt",
					"When it was withdrawn, if it was. It no longer applies from then on.",
				),
				withdrawn_by: t(
					"personalDataExport.readme.fields.employment.maternityEveningEndings.withdrawnBy",
					"Who withdrew it.",
				),
			},
		},
		maternity_authorizations: {
			summary: t(
				"personalDataExport.readme.fields.employment.maternityAuthorizations.summary",
				"The authority's time-limited authorizations for overtime or night work that an organization admin recorded for you.",
			),
			fields: {
				covers_overtime: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.coversOvertime",
					"Whether it allows overtime.",
				),
				covers_night_work: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.coversNightWork",
					"Whether it allows work between 22:00 and 06:00.",
				),
				authority: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.authority",
					"The authority that decided.",
				),
				decided_on: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.decidedOn",
					"The day of its decision.",
				),
				valid_from: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.validFrom",
					"The first day it is valid.",
				),
				valid_until: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.validUntil",
					"The last day it is valid.",
				),
				created_at: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.createdAt",
					"When it was recorded.",
				),
				created_by: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.createdBy",
					"Who recorded it.",
				),
				voided_at: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.voidedAt",
					"When it was voided, if it was. It no longer applies.",
				),
				voided_by: t(
					"personalDataExport.readme.fields.employment.maternityAuthorizations.voidedBy",
					"Who voided it.",
				),
			},
		},
		private_phone_number: {
			summary: t(
				"personalDataExport.readme.fields.employment.privatePhoneNumber.summary",
				"The private phone number you chose to give the organization, if any. It is deleted when your employment ends.",
			),
			fields: {
				...common("created_at", "created_by", "updated_at", "updated_by"),
				phone_number: t(
					"personalDataExport.readme.fields.employment.privatePhoneNumber.phoneNumber",
					"The phone number.",
				),
			},
		},
	};
}
