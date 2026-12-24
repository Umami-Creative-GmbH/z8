import { Suspense } from "react";
import { SettingsContentLoading } from "@/components/shells/settings-content-loading";
import { db } from "@/db";
import { getCurrentSettingsAccess } from "@/lib/auth-helpers";
import { redirectWithLocale } from "@/lib/navigation/locale-redirect";
import { meetsSettingsAccess } from "@/lib/organization-action/settings-access-level";
import { readEmergencyContacts } from "@/lib/organization/emergency-contacts/emergency-contacts";
import type { EmergencyContactsView } from "@/lib/organization/emergency-contacts/types";
import type { EmployeeReadScope } from "@/lib/organization/employee-read-types";
import { getEmployeeEquipment } from "@/lib/organization/equipment/actions";
import { readPersonalDetails } from "@/lib/organization/personal-details/personal-details";
import type { PersonalDetailsView } from "@/lib/organization/personal-details/types";
import { loadPersonnelFilePanelCapability } from "@/lib/personnel-file/panel";
import { employeeDisplayNames } from "@/lib/statutory/employee-display-names";
import { loadOrganizationTimezone } from "@/lib/timezone/load-organization-timezone";
import { isCanonicalUuid } from "@/lib/validations/canonical-uuid";
import { type EmployeeDetailRecord, getEmployee } from "../actions";
import { EmployeeDetailPageClient } from "./employee-detail-page-client";
import { EmployeePersonalDetailsPage } from "./employee-personal-details-page";

interface EmployeeDetailPageProps {
	params: Promise<{ employeeId: string }>;
	searchParams?: Promise<{ review?: string | string[] }>;
}

function snapshotDetail(scope: EmployeeReadScope, data: EmployeeDetailRecord) {
	return { scope, data, updatedAt: Date.now() };
}

export default function EmployeeDetailPage(props: EmployeeDetailPageProps) {
	return (
		<Suspense fallback={<SettingsContentLoading width="standard" />}>
			<EmployeeDetailPageContent {...props} />
		</Suspense>
	);
}

async function EmployeeDetailPageContent({ params, searchParams }: EmployeeDetailPageProps) {
	const [caller, { employeeId }, query] = await Promise.all([
		getCurrentSettingsAccess(),
		params,
		searchParams ?? Promise.resolve({ review: undefined }),
	]);
	// A notification links to one persisted review; only its id is passed on.
	const highlightedReviewId = isCanonicalUuid(query.review) ? query.review : null;

	if (!caller?.settingsAccess) {
		return redirectWithLocale("/settings");
	}
	const { organizationId, userId: currentUserId, settingsAccess } = caller;

	const scope = { organizationId, actorUserId: currentUserId, employeeId };

	if (!meetsSettingsAccess(settingsAccess, "scopedManager")) {
		// Below scoped manager the employee record stays closed; a covering payroll
		// access holder still decides the employee's personal details (#2071), and
		// the employee's managers and team leads read their emergency contacts (#2110).
		const [personalDetails, emergencyContacts] = await Promise.all([
			readPersonalDetails(scope),
			readEmergencyContacts(scope),
		]);
		const reduced = reducedView(personalDetails, emergencyContacts);
		if (!reduced) return redirectWithLocale("/settings");
		return reducedPage(organizationId, employeeId, reduced);
	}

	const [
		employeeResult,
		personnelFile,
		equipment,
		organizationTimezone,
		personalDetails,
		emergencyContacts,
	] = await Promise.all([
		getEmployee(employeeId),
		// Decided by the personnel file access resolver, never by settings access:
		// managers reach this page but not the personnel file (#865, ADR 0001).
		loadPersonnelFilePanelCapability(employeeId),
		// Equipment authority is independent of settings access and manager role.
		getEmployeeEquipment(employeeId),
		loadOrganizationTimezone(db, organizationId),
		// Decided by the personal details module alone: managers reach this page but
		// never an employee's bank account (#2069, spec #2068).
		readPersonalDetails(scope),
		// Decided by the emergency contacts module alone (#2110): managers through a
		// reporting line and team leads read them; payroll access alone gives none.
		readEmergencyContacts(scope),
	]);

	if (!employeeResult.success || employeeResult.data.organizationId !== organizationId) {
		// A manager outside the employee's scope may still hold a covering payroll
		// access grant, or lead one of the employee's teams.
		const reduced = reducedView(personalDetails, emergencyContacts);
		if (reduced) return reducedPage(organizationId, employeeId, reduced);
		return redirectWithLocale("/settings/employees");
	}

	return (
		<EmployeeDetailPageClient
			params={Promise.resolve({ employeeId })}
			currentUserId={currentUserId}
			organizationId={organizationId}
			organizationTimezone={organizationTimezone}
			initialSnapshot={snapshotDetail(
				{ userId: currentUserId, organizationId },
				employeeResult.data,
			)}
			settingsAccess={settingsAccess}
			highlightedReviewId={highlightedReviewId}
			personnelFile={personnelFile}
			equipment={equipment.success ? equipment.data : null}
			personalDetails={personalDetails}
			emergencyContacts={emergencyContacts}
		/>
	);
}

type ReducedView = {
	personalDetails: PersonalDetailsView | null;
	emergencyContacts: EmergencyContactsView | null;
};

/**
 * What of the employee a viewer without the employee record still gets: the
 * personal details they decide (never their own) and the emergency contacts
 * they read (their own live in their profile). Null when neither.
 */
function reducedView(
	personalDetails: PersonalDetailsView | null,
	emergencyContacts: EmergencyContactsView | null,
): ReducedView | null {
	const decided = personalDetails?.viewer.mayChange === true ? personalDetails : null;
	const read = emergencyContacts && !emergencyContacts.viewer.own ? emergencyContacts : null;
	if (!decided && !read) return null;
	return { personalDetails: decided, emergencyContacts: read };
}

/** The employee page reduced to what the modules let the viewer see of this employee. */
async function reducedPage(organizationId: string, employeeId: string, view: ReducedView) {
	const names = await employeeDisplayNames(db, organizationId, [employeeId]);
	return (
		<EmployeePersonalDetailsPage
			organizationId={organizationId}
			employeeName={names.get(employeeId) ?? ""}
			view={view.personalDetails}
			emergencyContacts={view.emergencyContacts}
		/>
	);
}
