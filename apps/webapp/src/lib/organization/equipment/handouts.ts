import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { db as database } from "@/db";
import { organization, user } from "@/db/auth-schema";
import { employee } from "@/db/schema";
import {
	equipmentAssignment,
	equipmentCorrection,
	equipmentHandout,
	equipmentHandover,
	equipmentItem,
	equipmentType,
} from "@/db/schema/equipment";
import { organizationProfile } from "@/db/schema/organization-profile";
import { buildAuthUserName } from "@/lib/auth/derived-user-name";
import { instantFromDate } from "@/lib/datetime/temporal-core";
import { AuthorizationError, ValidationError } from "@/lib/effect/errors";
import { PdfFontCoverageError } from "@/lib/pdf/pdf-fonts";
import { resolveOrganizationTimezone } from "@/lib/timezone/resolve-timezone";
import {
	type EquipmentActor,
	equipmentAccess,
	equipmentAssignmentScope,
	lockEquipmentContext,
} from "./access";
import { effectiveEquipmentDeadline } from "./deadlines";
import type {
	EquipmentHandoutPdf,
	EquipmentHandoutPdfLanguage,
	EquipmentHandoutRefusal,
} from "./handout-contracts";
import {
	type EquipmentHandoutPdfInput,
	type EquipmentHandoutPdfLine,
	renderEquipmentHandoutPdf,
} from "./handout-pdf";
import type { EquipmentHandoutPdfText } from "./handout-pdf-text";

const refused = () =>
	new AuthorizationError({
		message: "This equipment handout is not available.",
		resource: "equipment",
		action: "print_handout",
	});

/** The short document reference printed on a handout and in its file name. */
const handoutReference = (handoutId: string) => handoutId.slice(0, 8).toUpperCase();

type ReturnTerms = { returnRequired: boolean; explicitDeadline: string | null };

/**
 * The return terms an assignment was issued with: those the first issue
 * correction recorded as its `before`, or the current ones when none changed them.
 */
function originalReturnTerms(
	current: ReturnTerms,
	firstCorrection: Record<string, string | number | boolean | null> | undefined,
): ReturnTerms {
	if (!firstCorrection || !("returnRequired" in firstCorrection)) return current;
	return {
		returnRequired: firstCorrection.returnRequired === true,
		explicitDeadline:
			typeof firstCorrection.explicitDeadline === "string"
				? firstCorrection.explicitDeadline
				: null,
	};
}

/**
 * One handout as its PDF shows it (#2168, spec #2165): the organization's legal
 * identity, the employee, the issuing staff member and every retained line with
 * its original issue values. Owners and admins, an officer whose current scope
 * covers every retained line, and the handout's own employee may read it.
 * Anyone else, another organization's or a missing handout, and equipment
 * tracking switched off are refused with `AuthorizationError`.
 */
export async function readEquipmentHandout(
	db: typeof database,
	actor: EquipmentActor,
	handoutId: string,
): Promise<Omit<EquipmentHandoutPdfInput, "language" | "text">> {
	return db.transaction(async (tx) => {
		await lockEquipmentContext(tx, actor);
		const access = await equipmentAccess(tx, actor);
		const [handout] = await tx
			.select()
			.from(equipmentHandout)
			.where(
				and(
					eq(equipmentHandout.organizationId, actor.organizationId),
					eq(equipmentHandout.id, handoutId),
				),
			);
		if (!handout?.employeeId) throw refused();
		const lines = await tx
			.select({
				assignment: equipmentAssignment,
				typeName: equipmentType.name,
				identifier: equipmentItem.identifier,
				serialNumber: equipmentItem.serialNumber,
			})
			.from(equipmentAssignment)
			.innerJoin(
				equipmentType,
				and(
					eq(equipmentType.id, equipmentAssignment.typeId),
					eq(equipmentType.organizationId, equipmentAssignment.organizationId),
				),
			)
			.leftJoin(
				equipmentItem,
				and(
					eq(equipmentItem.id, equipmentAssignment.itemId),
					eq(equipmentItem.organizationId, equipmentAssignment.organizationId),
				),
			)
			.where(
				and(
					eq(equipmentAssignment.organizationId, actor.organizationId),
					eq(equipmentAssignment.handoutId, handout.id),
				),
			)
			.orderBy(asc(equipmentAssignment.id));
		if (!lines.length) throw refused();
		const own =
			!!access.employeeId &&
			lines.every((line) => line.assignment.employeeId === access.employeeId) &&
			handout.employeeId === access.employeeId;
		if (!own) {
			if (!access.canManage) throw refused();
			if (!access.all) {
				const [covered] = await tx
					.select({ count: sql<number>`count(*)::int` })
					.from(equipmentAssignment)
					.where(
						and(
							eq(equipmentAssignment.organizationId, actor.organizationId),
							eq(equipmentAssignment.handoutId, handout.id),
							equipmentAssignmentScope(access),
						),
					);
				if (covered?.count !== lines.length) throw refused();
			}
		}
		const assignmentIds = lines.map((line) => line.assignment.id);
		const issues = await tx
			.select()
			.from(equipmentHandover)
			.where(
				and(
					eq(equipmentHandover.organizationId, actor.organizationId),
					inArray(equipmentHandover.assignmentId, assignmentIds),
					eq(equipmentHandover.kind, "issue"),
				),
			);
		const issueOf = new Map(issues.map((issue) => [issue.assignmentId, issue]));
		const corrections = await tx
			.select({
				handoverId: equipmentCorrection.handoverId,
				before: equipmentCorrection.before,
			})
			.from(equipmentCorrection)
			.where(
				and(
					eq(equipmentCorrection.organizationId, actor.organizationId),
					inArray(equipmentCorrection.assignmentId, assignmentIds),
				),
			)
			.orderBy(asc(equipmentCorrection.recordedAt), asc(equipmentCorrection.id));
		const firstIssueCorrection = new Map<
			string,
			Record<string, string | number | boolean | null>
		>();
		for (const correction of corrections)
			if (correction.handoverId && !firstIssueCorrection.has(correction.handoverId))
				firstIssueCorrection.set(correction.handoverId, correction.before);
		const [subject] = await tx
			.select({
				personnelNumber: employee.employeeNumber,
				name: user.name,
				firstName: user.firstName,
				lastName: user.lastName,
			})
			.from(employee)
			.innerJoin(user, eq(user.id, employee.userId))
			.where(
				and(eq(employee.organizationId, actor.organizationId), eq(employee.id, handout.employeeId)),
			);
		const [issuer] = handout.issuedBy
			? await tx
					.select({ name: user.name, firstName: user.firstName, lastName: user.lastName })
					.from(user)
					.where(eq(user.id, handout.issuedBy))
			: [];
		const [owner] = await tx
			.select({
				name: organization.name,
				timezone: organization.timezone,
				legalName: organizationProfile.legalCompanyName,
				addressLine1: organizationProfile.addressLine1,
				addressLine2: organizationProfile.addressLine2,
				postalCode: organizationProfile.postalCode,
				city: organizationProfile.city,
				stateOrRegion: organizationProfile.stateOrRegion,
				country: organizationProfile.country,
			})
			.from(organization)
			.leftJoin(organizationProfile, eq(organizationProfile.organizationId, organization.id))
			.where(eq(organization.id, actor.organizationId));
		const pdfLines: EquipmentHandoutPdfLine[] = lines.map(({ assignment, ...line }) => {
			const issue = issueOf.get(assignment.id);
			const current = {
				returnRequired: assignment.returnRequired,
				explicitDeadline: assignment.explicitDeadline,
			};
			const original = originalReturnTerms(
				current,
				issue ? firstIssueCorrection.get(issue.id) : undefined,
			);
			const effective = issue?.effective;
			const corrected =
				(!!issue &&
					!!effective &&
					(effective.quantity !== issue.quantity ||
						effective.actualDate !== issue.actualDate ||
						effective.condition !== issue.condition ||
						effective.notes !== issue.notes)) ||
				original.returnRequired !== current.returnRequired ||
				original.explicitDeadline !== current.explicitDeadline;
			return {
				typeName: line.typeName,
				identifier: line.identifier,
				serialNumber: line.serialNumber,
				quantity: issue?.quantity ?? assignment.quantity,
				condition: issue?.condition ?? "unknown",
				returnRequired: original.returnRequired,
				returnDeadline: original.returnRequired
					? effectiveEquipmentDeadline(original.explicitDeadline, assignment.departureDeadline)
					: null,
				corrected,
			};
		});
		const address = owner?.legalName
			? [
					owner.addressLine1,
					owner.addressLine2,
					[owner.postalCode, owner.city].filter(Boolean).join(" "),
					owner.stateOrRegion,
					owner.country,
				].filter((line): line is string => !!line)
			: [];
		return {
			reference: handoutReference(handout.id),
			timezone: resolveOrganizationTimezone(owner?.timezone).timezone,
			organization: { name: owner?.legalName || owner?.name || "", address },
			employee: {
				name: subject ? buildAuthUserName(subject) : "",
				personnelNumber: subject?.personnelNumber?.trim() || null,
			},
			issuedBy: issuer ? buildAuthUserName(issuer) || null : null,
			handoutDate: handout.handoutDate,
			recordedAt: instantFromDate(handout.createdAt).toString(),
			lines: pdfLines,
			linesRemoved: lines.length < handout.lineCount,
		};
	});
}

/**
 * Renders a read handout in `language`. A text the PDF fonts cannot draw refuses
 * the whole PDF as `unprintable_characters`, naming the characters, instead of
 * printing gaps. The PDF is rendered on demand and never stored.
 */
export async function renderEquipmentHandout(
	handout: Awaited<ReturnType<typeof readEquipmentHandout>>,
	language: EquipmentHandoutPdfLanguage,
	text: EquipmentHandoutPdfText,
): Promise<EquipmentHandoutPdf | ValidationError> {
	try {
		const pdf = await renderEquipmentHandoutPdf({ ...handout, language, text });
		return {
			filename: `equipment-handout-${handout.reference.toLowerCase()}.pdf`,
			pdf: pdf.toString("base64"),
		};
	} catch (error) {
		if (!(error instanceof PdfFontCoverageError)) throw error;
		return new ValidationError({
			message: "The PDF fonts cannot draw some characters of this handout.",
			refusal: "unprintable_characters" satisfies EquipmentHandoutRefusal,
			value: { characters: error.codePoints },
		});
	}
}
