"use client";

import { IconLoader2, IconMapPin, IconTrash, IconUsers } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { type ComponentProps, useState } from "react";
import { z } from "zod";
import type { ShiftTemplate, ShiftWithRelations } from "@/app/[locale]/(app)/scheduling/types";
import { EmployeeSingleSelect, toSelectableEmployee } from "@/components/employee-select";
import { useTimeFormat } from "@/components/providers/user-preferences-provider";
import { SkillWarningAlert, SkillWarningBadge } from "@/components/scheduling/skill-warning-alert";
import { ActionPanelFooter } from "@/components/ui/action-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { TimeInput } from "@/components/ui/time-input";
import { useFormattingLocale } from "@/hooks/use-formatting-locale";
import { buildAuthUserDisplayName } from "@/lib/auth/derived-user-name";
import type { StaffingSuggestion } from "@/lib/scheduling/staffing/types";
import { formatTimeStringForPreference } from "@/lib/user-preferences/time-format";
import { StaffingSuggestionsPanel } from "./staffing-suggestions-panel";
import type { ShiftDialogEmployee, ShiftDialogLocation } from "./use-shift-dialog-data";
import type { ShiftDialogFormApi, ShiftDialogFormValues } from "./use-shift-dialog-form";

interface ShiftDialogSectionsProps {
	form: ShiftDialogFormApi;
	formValues: ShiftDialogFormValues;
	isManager: boolean;
	templates: ShiftTemplate[];
	locations: ShiftDialogLocation[];
	employees: ShiftDialogEmployee[];
	skillValidation: ComponentProps<typeof SkillWarningAlert>["validation"];
	isValidatingSkills: boolean;
	isEditing: boolean;
	shift: ShiftWithRelations | null;
	/** Staffing suggestions while the shift is open with its subarea, date and times set. */
	staffing: {
		suggestions: StaffingSuggestion[] | undefined;
		isLoading: boolean;
		isError: boolean;
	} | null;
	/** The server refused the save for want of a skill override reason (#893). */
	skillOverrideReasonRequested?: boolean;
}

interface ShiftDialogFooterBaseProps {
	onCancel: () => void;
}

export type ShiftDialogFooterProps = ShiftDialogFooterBaseProps &
	(
		| {
				mode: "create";
				canManage: true;
				status: "idle" | "saving";
		  }
		| {
				mode: "edit";
				canManage: true;
				status: "idle" | "saving" | "deleting";
				onDelete: () => void;
		  }
		| {
				mode: "create";
				canManage: false;
				status: "idle";
		  }
		| {
				mode: "edit";
				canManage: false;
				status: "idle";
		  }
	);

function getFieldErrorMessage(error: unknown) {
	if (typeof error === "string") {
		return error;
	}

	if (
		typeof error === "object" &&
		error !== null &&
		"message" in error &&
		typeof error.message === "string"
	) {
		return error.message;
	}

	return null;
}

function FieldErrorText({ errors, id }: { errors: readonly unknown[]; id?: string }) {
	const message = errors[0] ? getFieldErrorMessage(errors[0]) : null;

	if (!message) {
		return null;
	}

	return (
		<p id={id} role="alert" className="text-sm font-medium text-destructive">
			{message}
		</p>
	);
}

type SkillValidation = ShiftDialogSectionsProps["skillValidation"];

export function ShiftDialogSections({
	form,
	formValues,
	isManager,
	templates,
	locations,
	employees,
	skillValidation,
	isValidatingSkills,
	isEditing,
	shift,
	staffing,
	skillOverrideReasonRequested = false,
}: ShiftDialogSectionsProps) {
	return (
		<>
			<ShiftDateField form={form} isManager={isManager} />

			{isManager && templates.length > 0 && (
				<ShiftTemplateField form={form} templates={templates} />
			)}

			<ShiftTimeFields form={form} isManager={isManager} />

			{isManager && <ShiftSubareaField form={form} locations={locations} />}

			{isManager && (
				<ShiftEmployeeField form={form} employees={employees} skillValidation={skillValidation} />
			)}

			{isManager && (
				<ShiftAssignmentAssist
					form={form}
					formValues={formValues}
					skillValidation={skillValidation}
					isValidatingSkills={isValidatingSkills}
					staffing={staffing}
					skillOverrideReasonRequested={skillOverrideReasonRequested}
				/>
			)}

			{isManager && <ShiftNotesField form={form} />}

			{isEditing && shift && <ShiftStatusRow shift={shift} />}
		</>
	);
}

/** Manager-only staffing suggestions, skill warning and skill override reason. */
function ShiftAssignmentAssist({
	form,
	formValues,
	skillValidation,
	isValidatingSkills,
	staffing,
	skillOverrideReasonRequested,
}: Pick<
	ShiftDialogSectionsProps,
	"form" | "formValues" | "skillValidation" | "isValidatingSkills" | "staffing"
> & { skillOverrideReasonRequested: boolean }) {
	return (
		<>
			{staffing && (
				<StaffingSuggestionsPanel
					suggestions={staffing.suggestions}
					isLoading={staffing.isLoading}
					isError={staffing.isError}
					onPick={(employeeId) => form.setFieldValue("employeeId", employeeId)}
				/>
			)}

			{formValues.employeeId && formValues.subareaId && (
				<SkillWarningAlert validation={skillValidation} isLoading={isValidatingSkills} />
			)}

			{formValues.employeeId &&
				(skillOverrideReasonRequested || (skillValidation && !skillValidation.isQualified)) && (
					<ShiftSkillOverrideReasonField
						form={form}
						skillOverrideReasonRequested={skillOverrideReasonRequested}
					/>
				)}
		</>
	);
}

function ShiftDateField({ form, isManager }: { form: ShiftDialogFormApi; isManager: boolean }) {
	const { t } = useTranslate();

	return (
		<form.Field name="date" validators={{ onChange: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }}>
			{(field) => (
				<div className="flex flex-col gap-y-2">
					<Label htmlFor="shift-dialog-date">
						{t("scheduling:scheduling.shiftDialog.date", "Date")}
					</Label>
					<DatePicker
						id="shift-dialog-date"
						aria-invalid={field.state.meta.errors.length > 0 || undefined}
						aria-describedby={
							field.state.meta.errors.length > 0 ? "shift-dialog-date-error" : undefined
						}
						required
						value={field.state.value}
						onChange={field.handleChange}
						onBlur={field.handleBlur}
						disabled={!isManager}
						placeholder={t("scheduling:scheduling.shiftDialog.pickDate", "Pick a date")}
					/>
					<FieldErrorText id="shift-dialog-date-error" errors={field.state.meta.errors} />
				</div>
			)}
		</form.Field>
	);
}

function ShiftTemplateField({
	form,
	templates,
}: {
	form: ShiftDialogFormApi;
	templates: ShiftTemplate[];
}) {
	const { t } = useTranslate();
	const timeFormat = useTimeFormat();
	const locale = useFormattingLocale();

	return (
		<form.Field name="templateId">
			{(field) => (
				<div className="gap-y-2">
					<Label htmlFor="shift-dialog-template">
						{t("scheduling:scheduling.shiftDialog.template", "Template (Optional)")}
					</Label>
					<Select
						onValueChange={(value) => field.handleChange(value === "none" ? null : value)}
						value={field.state.value || "none"}
					>
						<SelectTrigger id="shift-dialog-template">
							<SelectValue
								placeholder={t(
									"scheduling:scheduling.shiftDialog.selectTemplate",
									"Select a template",
								)}
							/>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="none">
								{t("scheduling:scheduling.shiftDialog.noTemplate", "No template")}
							</SelectItem>
							{templates.flatMap((template) =>
								template.isActive
									? [
											<SelectItem key={template.id} value={template.id}>
												{template.name} (
												{formatTimeStringForPreference(template.startTime, timeFormat, locale)} –{" "}
												{formatTimeStringForPreference(template.endTime, timeFormat, locale)})
											</SelectItem>,
										]
									: [],
							)}
						</SelectContent>
					</Select>
					<p className="text-sm text-muted-foreground">
						{t(
							"scheduling:scheduling.shiftDialog.templateHelp",
							"Selecting a template will auto-fill the times",
						)}
					</p>
				</div>
			)}
		</form.Field>
	);
}

function ShiftTimeFields({ form, isManager }: { form: ShiftDialogFormApi; isManager: boolean }) {
	const { t } = useTranslate();

	return (
		<div className="grid grid-cols-2 gap-4">
			<form.Field
				name="startTime"
				validators={{
					onChange: z.string().regex(/^\d{2}:\d{2}$/, "Invalid time format"),
				}}
			>
				{(field) => (
					<div className="gap-y-2">
						<Label htmlFor="shift-dialog-start">
							{t("scheduling:scheduling.shiftDialog.startTime", "Start Time")}
						</Label>
						<TimeInput
							id="shift-dialog-start"
							name={field.name}
							aria-invalid={field.state.meta.errors.length > 0 || undefined}
							aria-describedby={
								field.state.meta.errors.length > 0 ? "shift-dialog-start-error" : undefined
							}
							value={field.state.value}
							onChange={(event) => field.handleChange(event.target.value)}
							onBlur={field.handleBlur}
							disabled={!isManager}
						/>
						<FieldErrorText id="shift-dialog-start-error" errors={field.state.meta.errors} />
					</div>
				)}
			</form.Field>

			<form.Field
				name="endTime"
				validators={{
					onChange: z.string().regex(/^\d{2}:\d{2}$/, "Invalid time format"),
				}}
			>
				{(field) => (
					<div className="gap-y-2">
						<Label htmlFor="shift-dialog-end">
							{t("scheduling:scheduling.shiftDialog.endTime", "End Time")}
						</Label>
						<TimeInput
							id="shift-dialog-end"
							name={field.name}
							aria-invalid={field.state.meta.errors.length > 0 || undefined}
							aria-describedby={
								field.state.meta.errors.length > 0 ? "shift-dialog-end-error" : undefined
							}
							value={field.state.value}
							onChange={(event) => field.handleChange(event.target.value)}
							onBlur={field.handleBlur}
							disabled={!isManager}
						/>
						<FieldErrorText id="shift-dialog-end-error" errors={field.state.meta.errors} />
					</div>
				)}
			</form.Field>
		</div>
	);
}

function ShiftSubareaField({
	form,
	locations,
}: {
	form: ShiftDialogFormApi;
	locations: ShiftDialogLocation[];
}) {
	const { t } = useTranslate();

	return (
		<form.Field name="subareaId">
			{(field) => (
				<div className="gap-y-2">
					<Label htmlFor="shift-dialog-subarea">
						<span className="flex items-center gap-2">
							<IconMapPin className="size-4" aria-hidden="true" />
							{t("scheduling:scheduling.shiftDialog.subarea", "Subarea")}
							<span className="text-destructive">*</span>
						</span>
					</Label>
					<Select onValueChange={field.handleChange} value={field.state.value}>
						<SelectTrigger id="shift-dialog-subarea">
							<SelectValue
								placeholder={t(
									"scheduling:scheduling.shiftDialog.selectSubarea",
									"Select a subarea…",
								)}
							/>
						</SelectTrigger>
						<SelectContent>
							{locations.flatMap((location) =>
								location.subareas.flatMap((subarea) =>
									subarea.isActive
										? [
												<SelectItem key={subarea.id} value={subarea.id}>
													{location.name} – {subarea.name}
												</SelectItem>,
											]
										: [],
								),
							)}
						</SelectContent>
					</Select>
					<p className="text-sm text-muted-foreground">
						{t("scheduling:scheduling.shiftDialog.subareaHelp", "Where this shift will take place")}
					</p>
				</div>
			)}
		</form.Field>
	);
}

function ShiftEmployeeField({
	form,
	employees,
	skillValidation,
}: {
	form: ShiftDialogFormApi;
	employees: ShiftDialogEmployee[];
	skillValidation: SkillValidation;
}) {
	const { t } = useTranslate();

	const openShiftLabel = t("scheduling:scheduling.shiftDialog.openShift", "Open Shift");
	const selectableEmployees = employees.map((employee) =>
		toSelectableEmployee({
			id: employee.id,
			name: buildAuthUserDisplayName(employee.user) || employee.id,
		}),
	);

	return (
		<form.Field name="employeeId">
			{(field) => (
				<div className="space-y-2">
					<div className="flex items-center justify-between gap-2">
						<Label htmlFor="shift-dialog-assignee">
							<span className="flex items-center gap-2">
								<IconUsers className="size-4" aria-hidden="true" />
								{t("scheduling:scheduling.shiftDialog.assignTo", "Assign To")}
							</span>
						</Label>
						{field.state.value && skillValidation && !skillValidation.isQualified && (
							<SkillWarningBadge validation={skillValidation} />
						)}
					</div>
					<EmployeeSingleSelect
						id="shift-dialog-assignee"
						className="space-y-0"
						value={field.state.value}
						onChange={(value) => field.handleChange(value)}
						placeholder={openShiftLabel}
						allowClear
						clearLabel={`${openShiftLabel} — ${t("scheduling:scheduling.shiftDialog.anyoneCanPickUp", "Anyone can pick up")}`}
						employees={selectableEmployees}
					/>
					<p className="text-sm text-muted-foreground">
						{t(
							"scheduling:scheduling.shiftDialog.openShiftHelp",
							'Leave as "Open Shift" to allow employees to claim it',
						)}
					</p>
				</div>
			)}
		</form.Field>
	);
}

function ShiftSkillOverrideReasonField({
	form,
	skillOverrideReasonRequested,
}: {
	form: ShiftDialogFormApi;
	skillOverrideReasonRequested: boolean;
}) {
	const { t } = useTranslate();

	return (
		<form.Field name="skillOverrideReason">
			{(field) => {
				// The server decides whether a reason is needed (#893); it asked and got none.
				const missing = skillOverrideReasonRequested && !field.state.value.trim();
				return (
					<div className="flex flex-col gap-y-2">
						<Label htmlFor="shift-dialog-skill-override-reason">
							{t("scheduling:scheduling.skills.overrideReason", "Reason for the skill override")}
						</Label>
						<Textarea
							id="shift-dialog-skill-override-reason"
							className="resize-none"
							value={field.state.value}
							onChange={(event) => field.handleChange(event.target.value)}
							onBlur={field.handleBlur}
							aria-invalid={missing || undefined}
							aria-describedby={missing ? "shift-dialog-skill-override-reason-error" : undefined}
						/>
						{missing && (
							<p
								id="shift-dialog-skill-override-reason-error"
								className="text-sm font-medium text-destructive"
							>
								{t(
									"scheduling:scheduling.skills.overrideReasonRequired",
									"Give a reason to assign an employee without every required skill.",
								)}
							</p>
						)}
					</div>
				);
			}}
		</form.Field>
	);
}

function ShiftNotesField({ form }: { form: ShiftDialogFormApi }) {
	const { t } = useTranslate();

	return (
		<form.Field name="notes">
			{(field) => (
				<div className="gap-y-2">
					<Label htmlFor="shift-dialog-notes">
						{t("scheduling:scheduling.shiftDialog.notes", "Notes (Optional)")}
					</Label>
					<Textarea
						id="shift-dialog-notes"
						name={field.name}
						placeholder={t(
							"scheduling:scheduling.shiftDialog.notesPlaceholder",
							"Any special instructions or notes...",
						)}
						className="resize-none"
						value={field.state.value}
						onChange={(event) => field.handleChange(event.target.value)}
						onBlur={field.handleBlur}
					/>
				</div>
			)}
		</form.Field>
	);
}

function ShiftStatusRow({ shift }: { shift: ShiftWithRelations }) {
	const { t } = useTranslate();

	return (
		<div className="flex items-center gap-2 text-sm">
			<span className="text-muted-foreground">
				{t("scheduling:scheduling.shiftDialog.status", "Status:")}
			</span>
			<Badge variant={shift.status === "published" ? "default" : "secondary"}>
				{shift.status === "published"
					? t("scheduling:scheduling.shiftDialog.published", "Published")
					: t("scheduling:scheduling.shiftDialog.draft", "Draft")}
			</Badge>
		</div>
	);
}

export function ShiftDialogFooterActions(props: ShiftDialogFooterProps) {
	const { t } = useTranslate();
	const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
	const isPending = props.status !== "idle";

	return (
		<ActionPanelFooter className="gap-2 sm:gap-0">
			{props.mode === "edit" && props.canManage && (
				<Button
					type="button"
					variant="destructive"
					onClick={() => {
						if (showDeleteConfirm) {
							props.onDelete();
							return;
						}

						setShowDeleteConfirm(true);
					}}
					disabled={isPending}
				>
					{props.status === "deleting" ? (
						<IconLoader2 className="size-4 animate-spin" />
					) : (
						<>
							<IconTrash className="size-4 mr-2" />
							{showDeleteConfirm
								? t("scheduling:scheduling.shiftDialog.confirmDelete", "Confirm Delete")
								: t("common.delete", "Delete")}
						</>
					)}
				</Button>
			)}
			<Button
				type="button"
				variant="outline"
				onClick={() => {
					setShowDeleteConfirm(false);
					props.onCancel();
				}}
				disabled={isPending}
			>
				{t("common.cancel", "Cancel")}
			</Button>
			{props.canManage && (
				<Button type="submit" disabled={isPending}>
					{props.status === "saving" ? (
						<>
							<IconLoader2 className="size-4 mr-2 animate-spin" />
							{t("common.saving", "Saving...")}
						</>
					) : props.mode === "edit" ? (
						t("scheduling:scheduling.shiftDialog.updateShift", "Update Shift")
					) : (
						t("scheduling:scheduling.shiftDialog.createShift", "Create Shift")
					)}
				</Button>
			)}
		</ActionPanelFooter>
	);
}
