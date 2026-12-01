"use client";
import {
	IconAlertCircle,
	IconArrowLeft,
	IconLoader2,
	IconPlus,
	IconSearch,
	IconTrash,
} from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EmployeeSingleSelect } from "@/components/employee-select";
import { EQUIPMENT_REFUSALS } from "@/components/settings/equipment/equipment-refusals";
import {
	ActionPanelBody,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { Textarea } from "@/components/ui/textarea";
import { comparePlainDates, parsePlainDate } from "@/lib/datetime/temporal-core";
import { changeEquipment } from "@/lib/organization/equipment/actions";
import {
	EQUIPMENT_HANDOUT_MAX_LINES,
	type EquipmentCondition,
	type EquipmentHandoutOutcome,
	type EquipmentView,
	equipmentConditionSchema,
} from "@/lib/organization/equipment/contracts";
import {
	actionErrorMessage,
	type RefusalOverrides,
} from "@/lib/organization-action/action-error-message";
import { cn } from "@/lib/utils";
import { useRouter } from "@/navigation";
import {
	accessoryChecklistError,
	firstError,
	IssueAccessoryChecklist,
} from "./equipment-accessory-checklist";
import { conditionLabel, type EquipmentTranslate } from "./equipment-copy";
import {
	candidateLabel,
	type HandoutCandidate,
	type HandoutDefaults,
	type HandoutDraft,
	type HandoutLineDraft,
	type HandoutLineTerms,
	type HandoutReturnChoice,
	handoutCandidate,
	handoutDefaults,
	newHandoutLine,
	reconcileAccessories,
	resolvedLineTerms,
	resolveHandoutLines,
	searchHandoutCandidates,
} from "./equipment-handout-draft";
import { actualDateError, quantityError } from "./equipment-handover-validation";
import { equipmentSelectClass, useCommandIdentity } from "./equipment-handovers";
import { EquipmentPhotoThumbnail } from "./equipment-photo";
import { toEquipmentPickerEmployee } from "./equipment-picker-employee";

/** Refusals that concern one line: the line is marked with this text. */
const LINE_REFUSALS = {
	item_unavailable: [
		"settings.equipment.handout.lineUnavailable",
		"This item is no longer available. Remove it from the handout.",
	],
	stale_revision: [
		"settings.equipment.handout.lineStale",
		"This line changed since the handout was started. Review it and confirm again.",
	],
	accessory_mismatch: [
		"settings.equipment.handout.lineAccessories",
		"The item’s accessory list changed. Check its accessories again.",
	],
	duplicate_item: [
		"settings.equipment.handout.lineDuplicate",
		"This item is already on the handout. Remove this line.",
	],
	archived: [
		"settings.equipment.handout.lineArchived",
		"This equipment type was archived. Remove the line.",
	],
	not_found: [
		"settings.equipment.handout.lineMissing",
		"This equipment no longer exists. Remove the line.",
	],
	conflicting_history: [
		"settings.equipment.handout.lineHistory",
		"This line conflicts with recorded history, such as an earlier handover date or a deadline before the handout date.",
	],
} satisfies RefusalOverrides;

const MAX_RESULTS = 8;

type Failure = { lineKey?: string; message: string };

function deadlineError(value: string, handoutDate: string, t: EquipmentTranslate) {
	if (!value) return undefined;
	try {
		return handoutDate && comparePlainDates(parsePlainDate(value), parsePlainDate(handoutDate)) < 0
			? t(
					"settings.equipment.handover.deadlineInvalid",
					"The return deadline must be on or after the handover date.",
				)
			: undefined;
	} catch {
		return t("settings.equipment.handover.dateInvalid", "Enter a valid calendar date.");
	}
}

function useHandoutForm({
	data,
	employeeId,
	onIssued,
}: {
	data: EquipmentView;
	employeeId?: string;
	onIssued: (assignmentId: string) => void;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const identity = useCommandIdentity();
	const [step, showStep] = useState<"build" | "review">("build");
	// Read by the submit handler, which may run before a re-render.
	const stepRef = useRef(step);
	const setStep = (next: "build" | "review") => {
		stepRef.current = next;
		showStep(next);
	};
	const [failure, setFailure] = useState<Failure | null>(null);
	const failed = () =>
		setFailure({
			message: t(
				"settings.equipment.handout.failed",
				"The handout could not be confirmed. Confirm it again, or reload equipment to check what was issued.",
			),
		});
	const refused = (
		outcome: Extract<EquipmentHandoutOutcome, { ok: false }>,
		lines: HandoutLineDraft[],
	) => {
		// Only a refusal of one line names it; the rest concern the whole handout.
		const line = outcome.lineIndex === undefined ? undefined : lines[outcome.lineIndex];
		setFailure({
			lineKey: line?.key,
			message: actionErrorMessage(
				t,
				{ refusal: outcome.reason },
				line ? { ...EQUIPMENT_REFUSALS, ...LINE_REFUSALS } : EQUIPMENT_REFUSALS,
			),
		});
	};
	const form = useForm({
		defaultValues: {
			employeeId: employeeId ?? "",
			handoutDate: "",
			defaults: handoutDefaults,
			lines: [],
		} as HandoutDraft,
		onSubmitInvalid: () => setStep("build"),
		onSubmit: async ({ value }) => {
			if (stepRef.current === "build") {
				setStep("review");
				return;
			}
			const lines = resolveHandoutLines(data, value);
			if (!lines) {
				const missing = value.lines.find((line) => !handoutCandidate(data, line));
				setFailure({
					lineKey: missing?.key,
					message: actionErrorMessage(t, { refusal: "item_unavailable" }, LINE_REFUSALS),
				});
				setStep("build");
				return;
			}
			const payload = {
				kind: "issue_handout" as const,
				employeeId: value.employeeId,
				handoutDate: value.handoutDate,
				lines,
			};
			setFailure(null);
			try {
				const result = await changeEquipment({ ...payload, requestId: identity(payload) });
				if (!result.success) return failed();
				if (!result.data.ok) {
					refused(result.data, value.lines);
					setStep("build");
					// Fresh revisions and availability for the corrected draft.
					router.refresh();
					return;
				}
				toast.success(t("settings.equipment.handout.saved", "Handout recorded."));
				router.refresh();
				const [first] = result.data.assignments;
				if (first) onIssued(first.assignmentId);
			} catch {
				failed();
			}
		},
	});
	return { form, step, setStep, failure, setFailure };
}

/**
 * Builds one equipment handout (#2174) for one employee and one date: defaults set
 * once, lines added through search with their photos, per-line overrides and
 * accessory checklists, a review, then confirm. The draft lives only here; a
 * refused handout returns to it with the failing line marked.
 */
export function EquipmentHandoutForm({
	data,
	employeeId,
	onIssued,
	onCancel,
}: {
	data: EquipmentView;
	/** Preset on an employee's page. */
	employeeId?: string;
	onIssued: (assignmentId: string) => void;
	onCancel: () => void;
}) {
	const { t } = useTranslate();
	const { form, step, setStep, failure, setFailure } = useHandoutForm({
		data,
		employeeId,
		onIssued,
	});
	// A refreshed read may list an item's accessories differently: each line's
	// checklist follows the item's current list, keeping what is still ticked.
	useEffect(() => {
		form.getFieldValue("lines").forEach((line, index) => {
			const candidate = handoutCandidate(data, line);
			if (candidate?.kind !== "individual") return;
			const next = reconcileAccessories(line.accessories, candidate.item.accessories);
			if (next) form.setFieldValue(`lines[${index}].accessories`, next);
		});
	}, [data, form]);
	const keys = useRef(0);
	const preset = employeeId
		? data.employees.find((employee) => employee.id === employeeId)
		: undefined;
	return (
		<>
			<ActionPanelHeader>
				<ActionPanelTitle>
					{t("settings.equipment.handout.title", "New equipment handout")}
				</ActionPanelTitle>
				<ActionPanelDescription className="break-words">
					{t(
						"settings.equipment.handout.description",
						"Several items and quantity equipment for one employee on one date. Each line becomes its own assignment. Dates use the organization’s timezone.",
					)}{" "}
					<span translate="no">{data.timezone}</span>
				</ActionPanelDescription>
			</ActionPanelHeader>
			<form
				noValidate
				className="flex min-h-0 flex-1 flex-col"
				onSubmit={(event) => {
					event.preventDefault();
					void form.handleSubmit();
				}}
			>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(pending) => (
						<>
							<ActionPanelBody className="min-w-0 space-y-5 break-words">
								<div hidden={step !== "build"} className="space-y-5">
									<fieldset disabled={pending} className="grid min-w-0 gap-4 sm:grid-cols-2">
										{preset ? (
											<div className="space-y-1">
												<p className="text-sm font-medium">
													{t("settings.equipment.handover.employee", "Current employee")}
												</p>
												<p className="text-sm">{preset.name}</p>
											</div>
										) : (
											<form.Field
												name="employeeId"
												validators={{
													onSubmit: ({ value }) =>
														!value
															? t(
																	"settings.equipment.handover.employeeRequired",
																	"Select a current employee.",
																)
															: undefined,
												}}
											>
												{(field) => (
													<TFormItem>
														<TFormLabel required>
															{t("settings.equipment.handover.employee", "Current employee")}
														</TFormLabel>
														<TFormControl hasError={field.state.meta.errors.length > 0}>
															<EmployeeSingleSelect
																className="space-y-0"
																aria-label={t(
																	"settings.equipment.handover.employee",
																	"Current employee",
																)}
																value={field.state.value || null}
																onChange={(value) => field.handleChange(value ?? "")}
																onBlur={field.handleBlur}
																placeholder={t(
																	"settings.equipment.handover.selectEmployee",
																	"Select a current employee…",
																)}
																employees={data.employees
																	.filter(
																		(employee) => !employee.former && employee.canIssue !== false,
																	)
																	.map((employee) =>
																		toEquipmentPickerEmployee(employee, { former: false }),
																	)}
															/>
														</TFormControl>
														<TFormMessage field={field} />
													</TFormItem>
												)}
											</form.Field>
										)}
										<form.Field
											name="handoutDate"
											validators={{
												onSubmit: ({ value }) => actualDateError(value, data.today, t),
											}}
										>
											{(field) => (
												<TFormItem>
													<TFormLabel required>
														{t("settings.equipment.handout.date", "Handout date")}
													</TFormLabel>
													<TFormControl hasError={field.state.meta.errors.length > 0}>
														<Input
															type="date"
															name={field.name}
															autoComplete="off"
															max={data.today}
															value={field.state.value}
															onChange={(event) => field.handleChange(event.target.value)}
															onBlur={field.handleBlur}
														/>
													</TFormControl>
													<TFormMessage field={field} />
												</TFormItem>
											)}
										</form.Field>
									</fieldset>
									<HandoutDefaultsFields form={form} pending={pending} />
									<form.Subscribe
										selector={(state) => [state.values.lines, state.values.defaults] as const}
									>
										{([lines, defaults]) => (
											<EquipmentSearch
												data={data}
												lines={lines}
												disabled={pending}
												onAdd={(candidate) => {
													if (form.getFieldValue("lines").length >= EQUIPMENT_HANDOUT_MAX_LINES)
														return;
													form.pushFieldValue(
														"lines",
														newHandoutLine(candidate, defaults, `line-${++keys.current}`),
													);
												}}
											/>
										)}
									</form.Subscribe>
									<HandoutLines
										form={form}
										data={data}
										pending={pending}
										failure={failure}
										onRemove={(index, key) => {
											form.removeFieldValue("lines", index);
											if (failure?.lineKey === key) setFailure(null);
										}}
									/>
								</div>
								{step === "review" ? <HandoutReview form={form} data={data} /> : null}
							</ActionPanelBody>
							{failure && !failure.lineKey ? (
								<Alert className="mx-6 mb-3 w-auto shrink-0 border-destructive/40">
									<IconAlertCircle aria-hidden="true" className="text-destructive" />
									<AlertDescription className="break-words text-card-foreground">
										{failure.message}
									</AlertDescription>
								</Alert>
							) : null}
							<ActionPanelFooter>
								{step === "review" ? (
									<Button
										type="button"
										variant="outline"
										disabled={pending}
										onClick={() => setStep("build")}
									>
										<IconArrowLeft className="size-4" aria-hidden="true" />
										{t("settings.equipment.handout.back", "Back to edit")}
									</Button>
								) : (
									<Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
										{t("common.cancel", "Cancel")}
									</Button>
								)}
								<Button type="submit" disabled={pending} aria-busy={pending}>
									{pending ? (
										<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
									) : null}
									{step === "review"
										? t("settings.equipment.handout.confirm", "Confirm handout")
										: t("settings.equipment.handout.review", "Review handout")}
								</Button>
							</ActionPanelFooter>
						</>
					)}
				</form.Subscribe>
			</form>
		</>
	);
}

type HandoutForm = ReturnType<typeof useHandoutForm>["form"];

function ConditionSelect({
	value,
	onChange,
	disabled,
}: {
	value: EquipmentCondition;
	onChange: (value: EquipmentCondition) => void;
	disabled: boolean;
}) {
	const { t } = useTranslate();
	const label = t("settings.equipment.handover.condition", "Condition");
	return (
		<TFormItem>
			<TFormLabel>{label}</TFormLabel>
			<select
				aria-label={label}
				className={equipmentSelectClass}
				value={value}
				disabled={disabled}
				onChange={(event) => onChange(equipmentConditionSchema.parse(event.target.value))}
			>
				{equipmentConditionSchema.options.map((condition) => (
					<option key={condition} value={condition}>
						{conditionLabel(condition, t)}
					</option>
				))}
			</select>
		</TFormItem>
	);
}

function ReturnSelect({
	value,
	onChange,
	disabled,
	withTypeDefault,
}: {
	value: HandoutReturnChoice;
	onChange: (value: HandoutReturnChoice) => void;
	disabled: boolean;
	/** The handout defaults may follow each type's own default. */
	withTypeDefault: boolean;
}) {
	const { t } = useTranslate();
	const label = t("settings.equipment.handout.return", "Return");
	return (
		<TFormItem>
			<TFormLabel>{label}</TFormLabel>
			<select
				aria-label={label}
				className={equipmentSelectClass}
				value={value}
				disabled={disabled}
				onChange={(event) =>
					onChange(
						event.target.value === "required"
							? "required"
							: event.target.value === "keep"
								? "keep"
								: "type",
					)
				}
			>
				{withTypeDefault ? (
					<option value="type">
						{t("settings.equipment.handout.returnType", "Each type’s default")}
					</option>
				) : null}
				<option value="required">
					{t("settings.equipment.handover.returnRequired", "Return required")}
				</option>
				<option value="keep">{t("settings.equipment.handout.keep", "Issued to keep")}</option>
			</select>
		</TFormItem>
	);
}

function DeadlineInput({
	value,
	onChange,
	disabled,
	error,
}: {
	value: string;
	onChange: (value: string) => void;
	disabled: boolean;
	error?: string;
}) {
	const { t } = useTranslate();
	return (
		<TFormItem>
			<TFormLabel>
				{t("settings.equipment.handout.deadline", "Return deadline (optional)")}
			</TFormLabel>
			<TFormControl hasError={!!error}>
				<Input
					type="date"
					autoComplete="off"
					value={value}
					disabled={disabled}
					onChange={(event) => onChange(event.target.value)}
				/>
			</TFormControl>
			{error ? <p className="text-sm text-destructive">{error}</p> : null}
		</TFormItem>
	);
}

function NotesInput({
	value,
	onChange,
	disabled,
}: {
	value: string;
	onChange: (value: string) => void;
	disabled: boolean;
}) {
	const { t } = useTranslate();
	const label = t("settings.equipment.handover.notes", "Notes (optional)");
	return (
		<TFormItem className="sm:col-span-2">
			<TFormLabel>{label}</TFormLabel>
			<TFormControl>
				<Textarea
					autoComplete="off"
					maxLength={4000}
					rows={2}
					value={value}
					disabled={disabled}
					onChange={(event) => onChange(event.target.value)}
				/>
			</TFormControl>
		</TFormItem>
	);
}

/** Set once for the whole handout; each line uses them unless it is overridden. */
function HandoutDefaultsFields({ form, pending }: { form: HandoutForm; pending: boolean }) {
	const { t } = useTranslate();
	return (
		<form.Field
			name="defaults"
			validators={{
				onSubmit: ({ value, fieldApi }) =>
					value.returnChoice === "keep"
						? undefined
						: deadlineError(value.explicitDeadline, fieldApi.form.getFieldValue("handoutDate"), t),
			}}
		>
			{(field) => {
				const defaults = field.state.value;
				const change = (next: Partial<HandoutDefaults>) =>
					field.handleChange({ ...defaults, ...next });
				return (
					<fieldset
						disabled={pending}
						className="grid min-w-0 gap-4 rounded-md border p-3 sm:grid-cols-2"
					>
						<legend className="px-1 text-sm font-medium">
							{t("settings.equipment.handout.defaults", "Defaults for every line")}
						</legend>
						<ConditionSelect
							value={defaults.condition}
							onChange={(condition) => change({ condition })}
							disabled={pending}
						/>
						<ReturnSelect
							withTypeDefault
							value={defaults.returnChoice}
							onChange={(returnChoice) =>
								change({
									returnChoice,
									explicitDeadline: returnChoice === "keep" ? "" : defaults.explicitDeadline,
								})
							}
							disabled={pending}
						/>
						{defaults.returnChoice !== "keep" ? (
							<DeadlineInput
								value={defaults.explicitDeadline}
								onChange={(explicitDeadline) => change({ explicitDeadline })}
								disabled={pending}
								error={firstError(field.state.meta.errors)}
							/>
						) : null}
						<NotesInput
							value={defaults.notes}
							onChange={(notes) => change({ notes })}
							disabled={pending}
						/>
					</fieldset>
				);
			}}
		</form.Field>
	);
}

/** Search available items and quantity equipment by identifier or type, sized for a phone. */
function EquipmentSearch({
	data,
	lines,
	disabled,
	onAdd,
}: {
	data: EquipmentView;
	lines: readonly HandoutLineDraft[];
	disabled: boolean;
	onAdd: (candidate: HandoutCandidate) => void;
}) {
	const { t } = useTranslate();
	const locale = useLocale();
	const [query, setQuery] = useState("");
	const results = query.trim() ? searchHandoutCandidates(data, query, lines) : undefined;
	const label = t("settings.equipment.handout.search", "Search available equipment");
	// A handout holds at most this many lines; the server refuses more.
	const full = lines.length >= EQUIPMENT_HANDOUT_MAX_LINES;
	const group = (candidates: HandoutCandidate[]) =>
		candidates.length ? (
			<>
				<ul className="divide-y rounded-md border">
					{candidates.slice(0, MAX_RESULTS).map((candidate) => (
						<SearchResult
							key={
								candidate.kind === "individual"
									? `item:${candidate.item.id}`
									: `type:${candidate.type.id}`
							}
							candidate={candidate}
							disabled={disabled || full}
							onAdd={onAdd}
						/>
					))}
				</ul>
				{candidates.length > MAX_RESULTS ? (
					<p className="text-sm text-muted-foreground">
						{t(
							"settings.equipment.handout.more",
							"{count} more match. Narrow the search to find them.",
							{ count: (candidates.length - MAX_RESULTS).toLocaleString(locale) },
						)}
					</p>
				) : null}
			</>
		) : null;
	return (
		<section
			className="min-w-0 space-y-2"
			aria-label={t("settings.equipment.handout.add", "Add equipment")}
		>
			<div className="relative">
				<IconSearch
					className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
					aria-hidden="true"
				/>
				<Input
					type="search"
					aria-label={label}
					placeholder={t(
						"settings.equipment.handout.searchPlaceholder",
						"Identifier or type, for example L-01 or T-Shirt",
					)}
					autoComplete="off"
					spellCheck={false}
					className="h-11 pl-9 sm:h-9"
					value={query}
					disabled={disabled}
					onChange={(event) => setQuery(event.target.value)}
				/>
			</div>
			{full ? (
				<p className="text-sm text-muted-foreground" role="status">
					{t("settings.equipment.handout.full", "A handout holds at most {max} lines.", {
						max: EQUIPMENT_HANDOUT_MAX_LINES.toLocaleString(locale),
					})}
				</p>
			) : null}
			{results ? (
				results.quantities.length || results.items.length ? (
					<div className="space-y-2">
						{group(results.quantities)}
						{group(results.items)}
					</div>
				) : (
					<p className="text-sm text-muted-foreground" role="status">
						{t("settings.equipment.handout.noResults", "No available equipment matches.")}
					</p>
				)
			) : null}
		</section>
	);
}

function SearchResult({
	candidate,
	disabled,
	onAdd,
}: {
	candidate: HandoutCandidate;
	disabled: boolean;
	onAdd: (candidate: HandoutCandidate) => void;
}) {
	const { t } = useTranslate();
	const name = candidateLabel(candidate);
	const photo = candidate.kind === "individual" ? candidate.item.photo : candidate.type.photo;
	return (
		<li>
			<button
				type="button"
				aria-label={t("settings.equipment.handout.addLine", "Add {name}", { name })}
				disabled={disabled}
				onClick={() => onAdd(candidate)}
				className="flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
			>
				<EquipmentPhotoThumbnail photo={photo} size="sm" />
				<span
					className="min-w-0 flex-1 truncate"
					translate={candidate.kind === "individual" ? "no" : undefined}
				>
					{name}
				</span>
				{candidate.kind === "quantity" ? (
					<span className="text-xs text-muted-foreground">
						{t("settings.equipment.handover.quantityType", "Quantity")}
					</span>
				) : null}
				<IconPlus className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			</button>
		</li>
	);
}

/** The draft's lines: photo, quantity, accessory checklist and the line's own terms. */
function HandoutLines({
	form,
	data,
	pending,
	failure,
	onRemove,
}: {
	form: HandoutForm;
	data: EquipmentView;
	pending: boolean;
	failure: Failure | null;
	onRemove: (index: number, key: string) => void;
}) {
	const { t } = useTranslate();
	return (
		<form.Field
			name="lines"
			mode="array"
			validators={{
				onSubmit: ({ value }) => {
					if (!value.length)
						return t(
							"settings.equipment.handout.linesRequired",
							"Add at least one item or quantity equipment.",
						);
					// Never review a line the current read no longer offers: it would be left out silently.
					if (value.some((line) => !handoutCandidate(data, line)))
						return t(
							"settings.equipment.handout.linesUnavailable",
							"Remove the equipment that is no longer available before reviewing.",
						);
					if (value.length > EQUIPMENT_HANDOUT_MAX_LINES)
						return t("settings.equipment.handout.full", "A handout holds at most {max} lines.", {
							max: String(EQUIPMENT_HANDOUT_MAX_LINES),
						});
					return undefined;
				},
			}}
		>
			{(field) => (
				<div className="space-y-3">
					{field.state.value.map((line, index) => (
						<HandoutLineFields
							key={line.key}
							form={form}
							data={data}
							index={index}
							line={line}
							pending={pending}
							failure={failure?.lineKey === line.key ? failure.message : undefined}
							onRemove={() => onRemove(index, line.key)}
						/>
					))}
					{field.state.meta.errors.length ? (
						<p role="alert" className="text-sm text-destructive">
							{firstError(field.state.meta.errors)}
						</p>
					) : null}
				</div>
			)}
		</form.Field>
	);
}

function HandoutLineFields({
	form,
	data,
	index,
	line,
	pending,
	failure,
	onRemove,
}: {
	form: HandoutForm;
	data: EquipmentView;
	index: number;
	line: HandoutLineDraft;
	pending: boolean;
	failure?: string;
	onRemove: () => void;
}) {
	const { t } = useTranslate();
	const candidate = handoutCandidate(data, line);
	const name = candidate
		? candidateLabel(candidate)
		: t("settings.equipment.handout.unavailableLine", "Equipment no longer available");
	const short = candidate?.kind === "individual" ? candidate.item.identifier : name;
	const photo = candidate
		? candidate.kind === "individual"
			? candidate.item.photo
			: candidate.type.photo
		: null;
	const message =
		failure ??
		(candidate ? undefined : actionErrorMessage(t, { refusal: "item_unavailable" }, LINE_REFUSALS));
	return (
		<fieldset
			disabled={pending}
			aria-invalid={message ? true : undefined}
			className={cn("min-w-0 space-y-3 rounded-md border p-3", message && "border-destructive")}
		>
			<legend className="sr-only">
				{t("settings.equipment.handout.lineLegend", "Line {number}: {name}", {
					number: index + 1,
					name,
				})}
			</legend>
			<div className="flex min-w-0 items-center gap-3">
				<EquipmentPhotoThumbnail photo={photo} size="md" />
				<p
					className="min-w-0 flex-1 text-sm font-medium"
					translate={candidate?.kind === "individual" ? "no" : undefined}
				>
					{name}
				</p>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label={t("settings.equipment.handout.remove", "Remove {name}", { name: short })}
					onClick={onRemove}
				>
					<IconTrash className="size-4" aria-hidden="true" />
				</Button>
			</div>
			{message ? (
				<p role="alert" className="text-sm text-destructive">
					{message}
				</p>
			) : null}
			{line.kind === "quantity" ? (
				<form.Field
					name={`lines[${index}].quantity`}
					validators={{ onSubmit: ({ value }) => quantityError(value, t) }}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel required>
								{t("settings.equipment.handover.quantity", "Quantity")}
							</TFormLabel>
							<TFormControl hasError={field.state.meta.errors.length > 0}>
								<Input
									type="number"
									inputMode="numeric"
									autoComplete="off"
									min={1}
									step={1}
									className="w-28"
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							</TFormControl>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
			) : null}
			<form.Field
				name={`lines[${index}].accessories`}
				validators={{ onSubmit: ({ value }) => accessoryChecklistError(value, t) }}
			>
				{(field) => (
					<IssueAccessoryChecklist
						drafts={field.state.value}
						onChange={field.handleChange}
						disabled={pending}
						error={firstError(field.state.meta.errors)}
					/>
				)}
			</form.Field>
			<LineTermsFields form={form} index={index} candidate={candidate} pending={pending} />
		</fieldset>
	);
}

/** "Use handout defaults", or the line's own condition, return terms and notes. */
function LineTermsFields({
	form,
	index,
	candidate,
	pending,
}: {
	form: HandoutForm;
	index: number;
	candidate: HandoutCandidate | undefined;
	pending: boolean;
}) {
	const { t } = useTranslate();
	return (
		<>
			<form.Field name={`lines[${index}].useDefaults`}>
				{(field) => (
					<label className="flex items-center gap-2 text-sm">
						<input
							type="checkbox"
							checked={field.state.value}
							onChange={(event) => {
								// Overriding starts from what the line would get now.
								if (!event.target.checked && candidate) {
									const line = form.getFieldValue(`lines[${index}]`);
									form.setFieldValue(
										`lines[${index}].own`,
										resolvedLineTerms(form.getFieldValue("defaults"), line, candidate),
									);
								}
								field.handleChange(event.target.checked);
							}}
						/>
						{t("settings.equipment.handout.useDefaults", "Use handout defaults")}
					</label>
				)}
			</form.Field>
			<form.Subscribe selector={(state) => state.values.lines[index]?.useDefaults ?? true}>
				{(useDefaults) =>
					useDefaults ? null : (
						<form.Field
							name={`lines[${index}].own`}
							validators={{
								onSubmit: ({ value, fieldApi }) =>
									value.returnRequired
										? deadlineError(
												value.explicitDeadline,
												fieldApi.form.getFieldValue("handoutDate"),
												t,
											)
										: undefined,
							}}
						>
							{(field) => {
								const own = field.state.value;
								const change = (next: Partial<HandoutLineTerms>) =>
									field.handleChange({ ...own, ...next });
								return (
									<div className="grid min-w-0 gap-4 sm:grid-cols-2">
										<ConditionSelect
											value={own.condition}
											onChange={(condition) => change({ condition })}
											disabled={pending}
										/>
										<ReturnSelect
											withTypeDefault={false}
											value={own.returnRequired ? "required" : "keep"}
											onChange={(choice) =>
												change({
													returnRequired: choice === "required",
													explicitDeadline: choice === "required" ? own.explicitDeadline : "",
												})
											}
											disabled={pending}
										/>
										{own.returnRequired ? (
											<DeadlineInput
												value={own.explicitDeadline}
												onChange={(explicitDeadline) => change({ explicitDeadline })}
												disabled={pending}
												error={firstError(field.state.meta.errors)}
											/>
										) : null}
										<NotesInput
											value={own.notes}
											onChange={(notes) => change({ notes })}
											disabled={pending}
										/>
									</div>
								);
							}}
						</form.Field>
					)
				}
			</form.Subscribe>
		</>
	);
}

/** What will be confirmed: every line with its resolved terms and accessories. */
function HandoutReview({ form, data }: { form: HandoutForm; data: EquipmentView }) {
	const { t } = useTranslate();
	const locale = useLocale();
	const date = (value: string) =>
		parsePlainDate(value).toLocaleString(locale, { dateStyle: "medium" });
	return (
		<form.Subscribe selector={(state) => state.values}>
			{(draft) => {
				const employee = data.employees.find((candidate) => candidate.id === draft.employeeId);
				return (
					<div className="space-y-4">
						<dl className="grid gap-2 text-sm sm:grid-cols-2">
							<div>
								<dt className="text-muted-foreground">
									{t("settings.equipment.handover.employee", "Current employee")}
								</dt>
								<dd>{employee?.name}</dd>
							</div>
							<div>
								<dt className="text-muted-foreground">
									{t("settings.equipment.handout.date", "Handout date")}
								</dt>
								<dd className="tabular-nums">
									{draft.handoutDate ? date(draft.handoutDate) : null}
								</dd>
							</div>
						</dl>
						<ul
							aria-label={t("settings.equipment.handout.lines", "Handout lines")}
							className="divide-y rounded-md border"
						>
							{draft.lines.map((line) => {
								const candidate = handoutCandidate(data, line);
								if (!candidate) return null;
								const terms = resolvedLineTerms(draft.defaults, line, candidate);
								const accessories = line.accessories
									.filter((accessory) => accessory.checked)
									.map((accessory) => `${accessory.quantity} × ${accessory.name}`);
								return (
									<li key={line.key} className="flex min-w-0 gap-3 p-3 text-sm">
										<EquipmentPhotoThumbnail
											photo={
												candidate.kind === "individual"
													? candidate.item.photo
													: candidate.type.photo
											}
											size="sm"
										/>
										<div className="min-w-0 flex-1 space-y-0.5">
											<p
												className="font-medium"
												translate={candidate.kind === "individual" ? "no" : undefined}
											>
												{candidate.kind === "quantity" ? `${line.quantity} × ` : null}
												{candidateLabel(candidate)}
											</p>
											<p className="text-muted-foreground">
												{[
													conditionLabel(terms.condition, t),
													terms.returnRequired
														? terms.explicitDeadline
															? t("settings.equipment.handout.returnBy", "Return by {date}", {
																	date: date(terms.explicitDeadline),
																})
															: t("settings.equipment.handover.returnRequired", "Return required")
														: t("settings.equipment.handout.keep", "Issued to keep"),
												].join(" · ")}
											</p>
											{accessories.length ? (
												<p className="text-muted-foreground">
													{t("settings.equipment.handout.accessories", "Accessories: {list}", {
														list: accessories.join(", "),
													})}
												</p>
											) : null}
										</div>
									</li>
								);
							})}
						</ul>
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.equipment.handout.reviewHelp",
								"Confirming issues every line or none. Afterwards you can print the handout PDF for signature.",
							)}
						</p>
					</div>
				);
			}}
		</form.Subscribe>
	);
}
