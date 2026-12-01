"use client";
import { IconAlertCircle, IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { type ReactNode, type RefObject, useContext, useRef } from "react";
import { EmployeeSingleSelect } from "@/components/employee-select";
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
import { Switch } from "@/components/ui/switch";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { Textarea } from "@/components/ui/textarea";
import {
	comparePlainDates,
	parsePlainDate,
} from "@/lib/datetime/temporal-core";
import {
	type EquipmentAssignmentView,
	type EquipmentChange,
	type EquipmentCondition,
	type EquipmentView,
	equipmentConditionSchema,
} from "@/lib/organization/equipment/contracts";
import {
	isPastUsableUntil,
	prefillUsableUntilDate,
} from "@/lib/organization/equipment/usable-until";
import { useRouter } from "@/navigation";
import {
	accessoryChecklistError,
	checkedAccessories,
	firstError,
	IssueAccessoryChecklist,
	issueAccessoryDrafts,
	ReceiptAccessoryChecklist,
	receiptAccessoryDrafts,
} from "./equipment-accessory-checklist";
import { conditionLabel, type EquipmentTranslate } from "./equipment-copy";
import { EquipmentFormErrorContext } from "./equipment-form-error-context";
import {
	actualDateError,
	quantityError,
} from "./equipment-handover-validation";
import { EquipmentPhotoThumbnail } from "./equipment-photo";
import { toEquipmentPickerEmployee } from "./equipment-picker-employee";
import {
	RegistrationPhotoField,
	useRegistrationPhotos,
} from "./equipment-registration-photos";
export const equipmentSelectClass =
	"h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
/**
 * Records a command; resolves with what it saved (truthy) once recorded, or
 * `false`: a refusal keeps the form open for review.
 */
/** A single-record command; an equipment handout has its own flow (#2174). */
export type SubmitHandover = (
	change: Exclude<EquipmentChange, { kind: "issue_handout" }>,
) => Promise<false | { id: string }>;
interface HandoverActions {
	submit: SubmitHandover;
	pending: boolean;
	onCancel: () => void;
}
/**
 * Every equipment form sits in an action panel: title and context in the header,
 * fields in the scrolling body, Cancel and the command in the footer. Render it
 * inside `ActionPanelContent`.
 */
export function EquipmentFormPanel({
	title,
	description,
	element,
	onSubmit,
	pending,
	onCancel,
	submitLabel,
	children,
}: {
	title: ReactNode;
	description?: ReactNode;
	element: RefObject<HTMLFormElement | null>;
	onSubmit: () => void;
	pending: boolean;
	onCancel: () => void;
	submitLabel: string;
	children: ReactNode;
}) {
	const { t } = useTranslate();
	const error = useContext(EquipmentFormErrorContext);
	return (
		<>
			<ActionPanelHeader>
				<ActionPanelTitle>{title}</ActionPanelTitle>
				{description ? (
					<ActionPanelDescription className="break-words">
						{description}
					</ActionPanelDescription>
				) : null}
			</ActionPanelHeader>
			<form
				ref={element}
				noValidate
				className="flex min-h-0 flex-1 flex-col"
				onSubmit={(event) => {
					event.preventDefault();
					onSubmit();
				}}
			>
				<ActionPanelBody className="min-w-0 space-y-4 break-words">
					{children}
				</ActionPanelBody>
				{error ? (
					<Alert className="mx-6 mb-3 w-auto shrink-0 border-destructive/40">
						<IconAlertCircle aria-hidden="true" className="text-destructive" />
						<AlertDescription className="break-words text-card-foreground">
							{error}
						</AlertDescription>
					</Alert>
				) : null}
				<ActionPanelFooter>
					<Button
						type="button"
						variant="outline"
						disabled={pending}
						onClick={onCancel}
					>
						{t("common.cancel", "Cancel")}
					</Button>
					<Button type="submit" disabled={pending} aria-busy={pending}>
						{pending ? (
							<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
						) : null}
						{submitLabel}
					</Button>
				</ActionPanelFooter>
			</form>
		</>
	);
}
const handoverDefaults = {
	actualDate: "",
	condition: "unknown" as EquipmentCondition,
	notes: "",
};
/** Preserve identity on uncertain retries; editing an unsaved payload starts a new command. */
export function useCommandIdentity() {
	const request = useRef<{ payload: string; id: string } | null>(null);
	return (payload: unknown) => {
		const serialized = JSON.stringify(payload);
		if (request.current?.payload !== serialized)
			request.current = { payload: serialized, id: crypto.randomUUID() };
		return request.current.id;
	};
}
interface StringField {
	name: string;
	state: { value: string; meta: { errors: unknown[] } };
	handleChange: (value: string) => void;
	handleBlur: () => void;
}
export function ActualDateField({
	field,
	today,
	pending,
	t,
}: {
	field: StringField;
	today: string;
	pending: boolean;
	t: EquipmentTranslate;
}) {
	return (
		<TFormItem>
			<TFormLabel required>
				{t("settings.equipment.handover.actualDate", "Actual handover date")}
			</TFormLabel>
			<TFormControl hasError={field.state.meta.errors.length > 0}>
				<Input
					type="date"
					name={field.name}
					autoComplete="off"
					max={today}
					value={field.state.value}
					onChange={(e) => field.handleChange(e.target.value)}
					onBlur={field.handleBlur}
					disabled={pending}
				/>
			</TFormControl>
			<TFormMessage field={field} />
		</TFormItem>
	);
}
export function ConditionField({
	value,
	onChange,
	disabled,
	t,
}: {
	value: EquipmentCondition;
	onChange: (value: EquipmentCondition) => void;
	disabled: boolean;
	t: EquipmentTranslate;
}) {
	return (
		<TFormItem>
			<TFormLabel>
				{t("settings.equipment.handover.condition", "Condition")}
			</TFormLabel>
			<TFormControl>
				<select
					name="condition"
					aria-label={t("settings.equipment.handover.condition", "Condition")}
					className={equipmentSelectClass}
					value={value}
					onChange={(e) =>
						onChange(equipmentConditionSchema.parse(e.target.value))
					}
					disabled={disabled}
				>
					{equipmentConditionSchema.options.map((condition) => (
						<option key={condition} value={condition}>
							{conditionLabel(condition, t)}
						</option>
					))}
				</select>
			</TFormControl>
		</TFormItem>
	);
}
export function NotesField({
	field,
	pending,
	t,
}: {
	field: StringField;
	pending: boolean;
	t: EquipmentTranslate;
}) {
	return (
		<TFormItem>
			<TFormLabel>
				{t("settings.equipment.handover.notes", "Notes (optional)")}
			</TFormLabel>
			<TFormControl>
				<Textarea
					name={field.name}
					autoComplete="off"
					maxLength={4000}
					value={field.state.value}
					onChange={(e) => field.handleChange(e.target.value)}
					onBlur={field.handleBlur}
					disabled={pending}
				/>
			</TFormControl>
			<TFormMessage field={field} />
		</TFormItem>
	);
}
export function QuantityField({
	field,
	pending,
	maximum,
	t,
}: {
	field: StringField;
	pending: boolean;
	maximum?: number;
	t: EquipmentTranslate;
}) {
	return (
		<TFormItem>
			<TFormLabel required>
				{t("settings.equipment.handover.quantity", "Quantity")}
			</TFormLabel>
			<TFormControl hasError={field.state.meta.errors.length > 0}>
				<Input
					type="number"
					inputMode="numeric"
					autoComplete="off"
					name={field.name}
					min={1}
					step={1}
					max={maximum ?? 2147483647}
					value={field.state.value}
					onChange={(event) => field.handleChange(event.target.value)}
					onBlur={field.handleBlur}
					disabled={pending}
				/>
			</TFormControl>
			<TFormMessage field={field} />
		</TFormItem>
	);
}
type IssueMode = "new" | "historical";
function useIssueEquipmentForm({
	mode,
	data,
	employeeId,
	itemId,
	submit,
	onRegistered,
}: {
	mode: IssueMode;
	data: EquipmentView;
	employeeId?: string;
	itemId?: string;
	submit: SubmitHandover;
	/** A new item was registered with this assignment. */
	onRegistered?: (assignmentId: string) => void;
}) {
	const identity = useCommandIdentity();
	const element = useRef<HTMLFormElement>(null);
	const selectableItems =
		mode === "historical"
			? (data.historicalItems ?? data.availableItems)
			: data.availableItems;
	const preselected = selectableItems.find((item) => item.id === itemId);
	const form = useForm({
		defaultValues: {
			...handoverDefaults,
			unknownDate: false,
			employmentPeriodId: "",
			endingContext: "",
			itemId: preselected?.id ?? "",
			typeId: "",
			generateIdentifier: false,
			identifier: "",
			serialNumber: "",
			usableUntilDate: "",
			quantity: "1",
			employeeId: employeeId ?? "",
			returnRequired: preselected?.defaultReturnRequired ?? true,
			explicitDeadline: "",
			/** The chosen item's (or new item's type's) accessories, unticked (ADR 0016). */
			accessories: issueAccessoryDrafts(preselected?.accessories ?? []),
		},
		onSubmitInvalid: () =>
			element.current
				?.querySelector<HTMLElement>('[aria-invalid="true"]')
				?.focus(),
		onSubmit: async ({ value }) => {
			const item = selectableItems.find(
				(candidate) => candidate.id === value.itemId,
			);
			const type = data.availableQuantityTypes.find(
				(candidate) => candidate.id === value.itemId,
			);
			if (!item && !type && value.itemId !== "new") return;
			const common = {
				employeeId: value.employeeId,
				actualDate: value.actualDate,
				condition: value.condition,
				notes: value.notes,
				returnRequired: value.returnRequired,
				explicitDeadline:
					value.returnRequired && value.explicitDeadline
						? value.explicitDeadline
						: null,
			};
			const ticked = checkedAccessories(value.accessories).map(({ key, quantity }) => ({
				name: key,
				quantity,
			}));
			const accessories = ticked.length ? { accessories: ticked } : {};
			const usableUntil = value.usableUntilDate
				? { usableUntilDate: value.usableUntilDate }
				: {};
			if (mode === "historical") {
				const evidence = {
					...common,
					...(value.endingContext
						? { endingContext: value.endingContext }
						: {}),
					actualDate: value.unknownDate ? null : value.actualDate,
					...(value.employmentPeriodId
						? { employmentPeriodId: value.employmentPeriodId }
						: {}),
				};
				if (value.itemId === "new") {
					const payload = value.generateIdentifier
						? {
								...evidence,
								kind: "register_historical_individual" as const,
								typeId: value.typeId,
								identifierMode: "generate" as const,
								serialNumber: value.serialNumber,
								...usableUntil,
								expectedRevision: 0 as const,
							}
						: {
								...evidence,
								kind: "register_historical_individual" as const,
								typeId: value.typeId,
								identifier: value.identifier,
								serialNumber: value.serialNumber,
								...usableUntil,
								expectedRevision: 0 as const,
							};
					const saved = await submit({ ...payload, requestId: identity(payload) });
					if (saved) onRegistered?.(saved.id);
				} else if (type) {
					const payload = {
						...evidence,
						kind: "record_historical_quantity" as const,
						typeId: type.id,
						quantity: Number(value.quantity),
						expectedRevision: type.revision,
					};
					await submit({ ...payload, requestId: identity(payload) });
				} else if (item) {
					const payload = {
						...evidence,
						kind: "record_historical_individual" as const,
						itemId: item.id,
						expectedRevision: item.revision,
					};
					await submit({ ...payload, requestId: identity(payload) });
				}
				return;
			}
			if (value.itemId === "new") {
				const payload = value.generateIdentifier
					? {
							...common,
							kind: "register_and_issue_individual" as const,
							typeId: value.typeId,
							identifierMode: "generate" as const,
							serialNumber: value.serialNumber,
							...usableUntil,
							expectedRevision: 0 as const,
							...accessories,
						}
					: {
							...common,
							kind: "register_and_issue_individual" as const,
							typeId: value.typeId,
							identifier: value.identifier,
							serialNumber: value.serialNumber,
							...usableUntil,
							expectedRevision: 0 as const,
							...accessories,
						};
				const saved = await submit({ ...payload, requestId: identity(payload) });
				if (saved) onRegistered?.(saved.id);
			} else if (type) {
				const payload = {
					...common,
					kind: "issue_quantity" as const,
					typeId: type.id,
					quantity: Number(value.quantity),
					expectedRevision: type.revision,
				};
				await submit({ ...payload, requestId: identity(payload) });
			} else if (item) {
				const payload = {
					...common,
					kind: "issue_individual" as const,
					itemId: item.id,
					expectedRevision: item.revision,
					...accessories,
				};
				await submit({ ...payload, requestId: identity(payload) });
			}
		},
	});
	return { form, element };
}
type IssueFormProps = HandoverActions & {
	data: EquipmentView;
	employeeId?: string;
	/** An available item to preselect, such as on that item's page. */
	itemId?: string;
};
export function IssueEquipmentForm(props: IssueFormProps) {
	return <EquipmentIssueForm {...props} mode="new" />;
}
export function HistoricalEquipmentForm(props: IssueFormProps) {
	return <EquipmentIssueForm {...props} mode="historical" />;
}
function EquipmentIssueForm({
	mode,
	data,
	employeeId,
	itemId,
	submit,
	pending,
	onCancel,
}: IssueFormProps & { mode: IssueMode }) {
	const { t } = useTranslate();
	const router = useRouter();
	const photos = useRegistrationPhotos(() => router.refresh());
	const { form, element } = useIssueEquipmentForm({
		mode,
		data,
		employeeId,
		itemId,
		submit,
		onRegistered: (assignmentId) => void photos.uploadForAssignment(assignmentId),
	});
	return (
		<EquipmentFormPanel
			element={element}
			pending={pending}
			onCancel={onCancel}
			onSubmit={() => void form.handleSubmit()}
			title={
				mode === "historical"
					? t("settings.equipment.historical.title", "Record existing holding")
					: t("settings.equipment.handover.issueTitle", "Issue equipment")
			}
			description={
				<>
					{t(
						"settings.equipment.handover.zone",
						"Handover dates and deadlines use the organization’s timezone.",
					)}{" "}
					<span translate="no">{data.timezone}</span>
				</>
			}
			submitLabel={
				mode === "historical"
					? t("settings.equipment.historical.save", "Save historical holding")
					: t("settings.equipment.handover.issue", "Record issuance")
			}
		>
			{mode === "historical" ? (
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.equipment.historical.help",
						"Record equipment already held by a current or former employee. Entry time and recorder are saved separately from the actual issue date. This creates no physical receipt.",
					)}
				</p>
			) : null}
			<fieldset
				disabled={pending}
				className="grid min-w-0 gap-4 sm:grid-cols-2"
			>
				<EquipmentChoiceFields
					form={form}
					data={data}
					mode={mode}
					pending={pending}
				/>
				<IssueSubjectField
					form={form}
					data={data}
					mode={mode}
					employeeId={employeeId}
				/>
				<IssueDateFields
					form={form}
					data={data}
					mode={mode}
					pending={pending}
				/>
				<form.Field name="condition">
					{(field) => (
						<ConditionField
							value={field.state.value}
							onChange={field.handleChange}
							disabled={pending}
							t={t}
						/>
					)}
				</form.Field>
			</fieldset>
			<form.Subscribe selector={(state) => state.values.itemId}>
				{(itemId) =>
					itemId === "new" ? (
						<RegistrationFields
							form={form}
							data={data}
							mode={mode}
							pending={pending}
						>
							<RegistrationPhotoField photos={photos} disabled={pending} />
						</RegistrationFields>
					) : null
				}
			</form.Subscribe>
			{mode === "new" ? (
				<form.Field
					name="accessories"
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
			) : null}
			<ReturnAgreementFields form={form} pending={pending} />
			<form.Field name="notes">
				{(field) => <NotesField field={field} pending={pending} t={t} />}
			</form.Field>
		</EquipmentFormPanel>
	);
}
function RegistrationFields({
	form,
	data,
	mode,
	pending,
	children,
}: {
	form: ReturnType<typeof useIssueEquipmentForm>["form"];
	data: EquipmentView;
	mode: IssueMode;
	pending: boolean;
	/** Further fields of the new item, such as its photos. */
	children?: ReactNode;
}) {
	const { t } = useTranslate();
	return (
		<fieldset
			disabled={pending}
			className="grid gap-4 rounded-md border p-3 sm:grid-cols-2"
		>
			<legend className="px-1 text-sm font-medium">
				{t("settings.equipment.handover.newIdentity", "New item identity")}
			</legend>
			<form.Field
				name="typeId"
				validators={{
					onSubmit: ({ value }) =>
						!value
							? t(
									"settings.equipment.handover.typeRequired",
									"Select an equipment type.",
								)
							: undefined,
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel required>
							{t("settings.equipment.handover.type", "Equipment type")}
						</TFormLabel>
						<TFormControl hasError={field.state.meta.errors.length > 0}>
							<select
								aria-label={t(
									"settings.equipment.handover.type",
									"Equipment type",
								)}
								className={equipmentSelectClass}
								value={field.state.value}
								onBlur={field.handleBlur}
								onChange={(e) => {
									field.handleChange(e.target.value);
									const type = data.registrationTypes.find(
										(type) => type.id === e.target.value,
									);
									if (type) {
										form.setFieldValue(
											"returnRequired",
											type.defaultReturnRequired,
										);
										form.setFieldValue("explicitDeadline", "");
									}
									form.setFieldValue(
										"accessories",
										issueAccessoryDrafts(type?.accessories ?? []),
									);
									form.setFieldValue(
										"usableUntilDate",
										prefillUsableUntilDate(data.today, type?.defaultLifespan),
									);
								}}
							>
								<option value="">
									{t(
										"settings.equipment.handover.selectType",
										"Select an equipment type…",
									)}
								</option>
								{data.registrationTypes.map((type) => (
									<option key={type.id} value={type.id}>
										{type.name}
									</option>
								))}
							</select>
						</TFormControl>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
			<form.Field name="generateIdentifier">
				{(field) => (
					<TFormItem className="flex items-start justify-between gap-4 rounded-lg border p-3 sm:col-span-2">
						<div className="min-w-0 space-y-1">
							<TFormLabel>
								{t(
									"settings.equipment.items.generateIdentifier",
									"Generate equipment identifier",
								)}
							</TFormLabel>
							<TFormDescription>
								{t(
									"settings.equipment.items.generateIdentifierHelp",
									"Let Z8 assign the next free identifier for this type’s prefix when you save.",
								)}
							</TFormDescription>
						</div>
						<TFormControl>
							<Switch
								checked={field.state.value}
								onCheckedChange={(checked) => {
									field.handleChange(checked);
									if (checked) {
										form.setFieldMeta("identifier", (prev) => ({
											...prev,
											errors: [],
											errorMap: {},
										}));
									}
								}}
								disabled={pending}
							/>
						</TFormControl>
					</TFormItem>
				)}
			</form.Field>
			<form.Subscribe
				selector={(state) => ({
					generateIdentifier: state.values.generateIdentifier,
					typeId: state.values.typeId,
				})}
			>
				{({ generateIdentifier, typeId }) => {
					const selectedType = generateIdentifier
						? data.registrationTypes.find((type) => type.id === typeId)
						: undefined;
					const preview = selectedType?.nextIdentifierPreview ?? null;
					return (
						<>
							<div role="status" className={generateIdentifier ? "sm:col-span-2" : "sr-only"}>
								{generateIdentifier ? (
									<div className="space-y-1 rounded-lg border bg-muted/40 p-3 text-sm">
										<p className="font-medium">
											{t(
												"settings.equipment.items.provisionalPreviewLabel",
												"Provisional next identifier",
											)}
										</p>
										{preview ? (
											<>
												<p
													className="font-mono text-base font-semibold"
													translate="no"
												>
													{preview}
												</p>
												<p className="text-muted-foreground">
													{t(
														"settings.equipment.items.provisionalPreviewHelp",
														"Provisional preview only — the final identifier is assigned on save and skips any identifier already taken.",
													)}
												</p>
											</>
										) : (
											<p className="text-muted-foreground">
												{t(
													"settings.equipment.items.provisionalPreviewSelectType",
													"Select an equipment type to preview the next provisional identifier.",
												)}
											</p>
										)}
									</div>
								) : null}
							</div>
							{!generateIdentifier ? (
								<form.Field
									name="identifier"
									validators={{
										onSubmit: ({ value, fieldApi }) =>
											fieldApi.form.state.values.generateIdentifier
												? undefined
												: !value.trim()
													? t(
															"settings.equipment.handover.identifierRequired",
															"Enter an equipment identifier.",
														)
													: undefined,
									}}
								>
									{(field) => (
										<TFormItem>
											<TFormLabel required>
												{t(
													"settings.equipment.handover.identifier",
													"Equipment identifier",
												)}
											</TFormLabel>
											<TFormControl hasError={field.state.meta.errors.length > 0}>
												<Input
													name={field.name}
													spellCheck={false}
													value={field.state.value}
													maxLength={100}
													autoComplete="off"
													onBlur={field.handleBlur}
													onChange={(e) => field.handleChange(e.target.value)}
												/>
											</TFormControl>
											<TFormMessage field={field} />
										</TFormItem>
									)}
								</form.Field>
							) : null}
						</>
					);
				}}
			</form.Subscribe>
			<form.Field name="serialNumber">
				{(field) => (
					<TFormItem>
						<TFormLabel>
							{t(
								"settings.equipment.handover.serial",
								"Manufacturer serial number (optional)",
							)}
						</TFormLabel>
						<TFormControl>
							<Input
								name={field.name}
								spellCheck={false}
								value={field.state.value}
								maxLength={200}
								autoComplete="off"
								onBlur={field.handleBlur}
								onChange={(e) => field.handleChange(e.target.value)}
							/>
						</TFormControl>
					</TFormItem>
				)}
			</form.Field>
			<form.Field
				name="usableUntilDate"
				validators={{
					onSubmit: ({ value, fieldApi }) => {
						if (!value) return undefined;
						try {
							parsePlainDate(value);
						} catch {
							return t(
								"settings.equipment.handover.dateInvalid",
								"Enter a valid calendar date.",
							);
						}
						if (mode === "new") {
							if (isPastUsableUntil(value, data.today)) {
								return t(
									"settings.equipment.errors.usableUntilInPast",
									"The usable-until date cannot be before today in the organization’s timezone.",
								);
							}
							return undefined;
						}
						const actual = fieldApi.form.state.values.unknownDate
							? ""
							: fieldApi.form.state.values.actualDate;
						if (
							actual &&
							comparePlainDates(parsePlainDate(value), parsePlainDate(actual)) < 0
						) {
							return t(
								"settings.equipment.handover.usableUntilBeforeIssue",
								"The usable-until date cannot be earlier than the handover date.",
							);
						}
						return undefined;
					},
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel hasError={field.state.meta.errors.length > 0}>
							{t(
								"settings.equipment.items.usableUntilOptional",
								"Usable until (optional)",
							)}
						</TFormLabel>
						<TFormControl hasError={field.state.meta.errors.length > 0}>
							<Input
								type="date"
								name={field.name}
								min={mode === "new" ? data.today : undefined}
								value={field.state.value}
								autoComplete="off"
								onBlur={field.handleBlur}
								onChange={(e) => field.handleChange(e.target.value)}
							/>
						</TFormControl>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
			{children}
		</fieldset>
	);
}
/** The chosen item's or quantity type's photo, so staff can check they picked the right one. */
function SelectedEquipmentPhoto({
	data,
	mode,
	selectedId,
}: {
	data: EquipmentView;
	mode: IssueMode;
	selectedId: string;
}) {
	const selectableItems =
		mode === "historical"
			? (data.historicalItems ?? data.availableItems)
			: data.availableItems;
	const item = selectableItems.find((candidate) => candidate.id === selectedId);
	const type = data.availableQuantityTypes.find((candidate) => candidate.id === selectedId);
	const chosen = item ?? type;
	if (!chosen) return null;
	return (
		<div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
			<EquipmentPhotoThumbnail photo={chosen.photo} size="sm" />
			<span className="truncate" translate={item ? "no" : undefined}>
				{item ? `${item.identifier} · ${item.typeName}` : type?.name}
			</span>
		</div>
	);
}
function ReturnAgreementFields({
	form,
	pending,
}: {
	form: ReturnType<typeof useIssueEquipmentForm>["form"];
	pending: boolean;
}) {
	const { t } = useTranslate();
	return (
		<>
			<form.Field name="returnRequired">
				{(field) => (
					<label className="flex items-center gap-2 text-sm">
						<input
							name={field.name}
							type="checkbox"
							checked={field.state.value}
							disabled={pending}
							onChange={(e) => {
								field.handleChange(e.target.checked);
								if (!e.target.checked)
									form.setFieldValue("explicitDeadline", "");
							}}
						/>
						{t("settings.equipment.handover.returnRequired", "Return required")}
					</label>
				)}
			</form.Field>
			<form.Subscribe selector={(state) => state.values.returnRequired}>
				{(required) =>
					required ? (
						<form.Field
							name="explicitDeadline"
							validators={{
								onSubmit: ({ value }) => {
									if (!value) return undefined;
									try {
										parsePlainDate(value);
									} catch {
										return t(
											"settings.equipment.handover.dateInvalid",
											"Enter a valid calendar date.",
										);
									}
									return form.getFieldValue("actualDate") &&
										comparePlainDates(
											parsePlainDate(value),
											parsePlainDate(form.getFieldValue("actualDate")),
										) < 0
										? t(
												"settings.equipment.handover.deadlineInvalid",
												"The return deadline must be on or after the handover date.",
											)
										: undefined;
								},
							}}
						>
							{(field) => (
								<TFormItem>
									<TFormLabel>
										{t(
											"settings.equipment.handover.deadline",
											"Explicit return deadline (optional)",
										)}
									</TFormLabel>
									<TFormControl hasError={field.state.meta.errors.length > 0}>
										<Input
											type="date"
											name={field.name}
											autoComplete="off"
											value={field.state.value}
											onChange={(e) => field.handleChange(e.target.value)}
											onBlur={field.handleBlur}
											disabled={pending}
										/>
									</TFormControl>
									<TFormMessage field={field} />
								</TFormItem>
							)}
						</form.Field>
					) : (
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.equipment.handover.keepHelp",
								"Issued to keep: no deadline or return obligation. Equipment remains held until physically received back.",
							)}
						</p>
					)
				}
			</form.Subscribe>
		</>
	);
}
export function ReceiveEquipmentForm({
	assignment,
	today,
	timezone,
	submit,
	pending,
	onCancel,
}: HandoverActions & {
	assignment: EquipmentAssignmentView;
	today: string;
	timezone: string;
}) {
	const { t } = useTranslate();
	const identity = useCommandIdentity();
	const element = useRef<HTMLFormElement>(null);
	const form = useForm({
		defaultValues: {
			...handoverDefaults,
			quantity: "1",
			/** Accessories still to come back with the item, unticked (ADR 0016). */
			accessories: receiptAccessoryDrafts(assignment),
		},
		onSubmitInvalid: () =>
			element.current
				?.querySelector<HTMLElement>('[aria-invalid="true"]')
				?.focus(),
		onSubmit: async ({ value }) => {
			const { quantity, accessories, ...handover } = value;
			const common = {
				assignmentId: assignment.id,
				expectedRevision: assignment.revision,
				...handover,
			};
			const received = checkedAccessories(accessories).map((line) => ({
				accessoryId: line.key,
				quantity: line.quantity,
			}));
			const payload =
				assignment.trackingMode === "quantity"
					? {
							...common,
							kind: "receive_quantity" as const,
							quantity: Number(quantity),
						}
					: {
							...common,
							kind: "receive_individual" as const,
							...(received.length ? { accessories: received } : {}),
						};
			await submit({ ...payload, requestId: identity(payload) });
		},
	});
	return (
		<EquipmentFormPanel
			element={element}
			pending={pending}
			onCancel={onCancel}
			onSubmit={() => void form.handleSubmit()}
			title={t(
				"settings.equipment.handover.receiveTitle",
				"Confirm physical receipt",
			)}
			description={
				<>
					<span translate="no">{assignment.identifier}</span> ·{" "}
					{assignment.holderName} · <span translate="no">{timezone}</span>
				</>
			}
			submitLabel={t("settings.equipment.handover.receive", "Record receipt")}
		>
			<div className="grid gap-4 sm:grid-cols-2">
				{assignment.trackingMode === "quantity" ? (
					<form.Field
						name="quantity"
						validators={{
							onSubmit: ({ value }) =>
								quantityError(value, t, assignment.receivableQuantity),
						}}
					>
						{(field) => (
							<QuantityField
								field={field}
								pending={pending}
								maximum={assignment.receivableQuantity}
								t={t}
							/>
						)}
					</form.Field>
				) : null}
				<form.Field
					name="actualDate"
					validators={{
						onSubmit: ({ value }) =>
							actualDateError(value, today, t) ??
							(value &&
							assignment.issue.actualDate &&
							comparePlainDates(
								parsePlainDate(value),
								parsePlainDate(assignment.issue.actualDate),
							) < 0
								? t(
										"settings.equipment.handover.receiptBeforeIssue",
										"Receipt cannot precede the recorded issuance.",
									)
								: undefined),
					}}
				>
					{(field) => (
						<ActualDateField
							field={field}
							today={today}
							pending={pending}
							t={t}
						/>
					)}
				</form.Field>
				<form.Field name="condition">
					{(field) => (
						<ConditionField
							value={field.state.value}
							onChange={field.handleChange}
							disabled={pending}
							t={t}
						/>
					)}
				</form.Field>
			</div>
			<form.Field
				name="accessories"
				validators={{ onSubmit: ({ value }) => accessoryChecklistError(value, t) }}
			>
				{(field) => (
					<ReceiptAccessoryChecklist
						drafts={field.state.value}
						onChange={field.handleChange}
						disabled={pending}
						error={firstError(field.state.meta.errors)}
						returnRequired={assignment.returnRequired}
						help={
							assignment.returnRequired
								? t(
										"settings.equipment.accessories.receiptHelp",
										"Tick what came back with the item. The item is received either way; any accessory still to come back that you leave unticked stays owed by {holder}.",
										{ holder: assignment.holderName },
									)
								: t(
										"settings.equipment.accessories.receiptKeepHelp",
										"Issued to keep: tick what came back with the item. Any accessory still to come back that you leave unticked stays with {holder}.",
										{ holder: assignment.holderName },
									)
						}
					/>
				)}
			</form.Field>
			<form.Field name="notes">
				{(field) => <NotesField field={field} pending={pending} t={t} />}
			</form.Field>
			<p className="text-sm text-muted-foreground">
				{t(
					"settings.equipment.handover.receiptHelp",
					"Record only the quantity physically received, with its own condition and notes. Damaged individual items stay unavailable pending clearance.",
				)}
			</p>
		</EquipmentFormPanel>
	);
}

type IssueFieldsProps = {
	form: ReturnType<typeof useIssueEquipmentForm>["form"];
	data: EquipmentView;
	pending: boolean;
	mode: IssueMode;
	employeeId?: string;
};
function EquipmentChoiceFields({
	form,
	data,
	mode,
	pending,
}: Pick<IssueFieldsProps, "form" | "data" | "mode" | "pending">) {
	const { t } = useTranslate();
	const selectableItems =
		mode === "historical"
			? (data.historicalItems ?? data.availableItems)
			: data.availableItems;
	return (
		<>
			{" "}
			<form.Field
				name="itemId"
				validators={{
					onSubmit: ({ value }) =>
						!value
							? t(
									"settings.equipment.handover.itemRequired",
									"Select an available item or quantity type.",
								)
							: undefined,
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel required>
							{t("settings.equipment.handover.item", "Equipment item")}
						</TFormLabel>
						<TFormControl hasError={field.state.meta.errors.length > 0}>
							<select
								name={field.name}
								aria-label={t(
									"settings.equipment.handover.item",
									"Equipment item",
								)}
								className={equipmentSelectClass}
								value={field.state.value}
								onBlur={field.handleBlur}
								onChange={(e) => {
									field.handleChange(e.target.value);
									const selected =
										selectableItems.find(
											(item) => item.id === e.target.value,
										) ??
										data.availableQuantityTypes.find(
											(type) => type.id === e.target.value,
										);
									if (selected) {
										form.setFieldValue(
											"returnRequired",
											selected.defaultReturnRequired,
										);
										form.setFieldValue("explicitDeadline", "");
									}
									// A new choice starts from its own list, unticked; quantity equipment has none.
									// Back to registration, the still-selected type's defaults apply again.
									const registering =
										e.target.value === "new"
											? data.registrationTypes.find(
													(type) => type.id === form.getFieldValue("typeId"),
												)
											: undefined;
									// Return terms follow the current choice: back to registration, the type's default.
									if (registering) {
										form.setFieldValue("returnRequired", registering.defaultReturnRequired);
										form.setFieldValue("explicitDeadline", "");
									}
									form.setFieldValue(
										"accessories",
										issueAccessoryDrafts(
											registering
												? registering.accessories
												: selected && "accessories" in selected
													? selected.accessories
													: [],
										),
									);
								}}
							>
								<option value="">
									{t(
										"settings.equipment.handover.selectItem",
										"Select an item or quantity type…",
									)}
								</option>
								{data.registrationTypes.length ? (
									<option value="new">
										{t(
											"settings.equipment.handover.registerNew",
											"Register a new item during issuance",
										)}
									</option>
								) : null}
								{data.availableQuantityTypes.map((type) => (
									<option key={type.id} value={type.id}>
										{type.name} ·{" "}
										{t("settings.equipment.handover.quantityType", "Quantity")}
									</option>
								))}
								{selectableItems.map((item) => (
									<option key={item.id} value={item.id}>
										{item.identifier} · {item.typeName}
									</option>
								))}
							</select>
						</TFormControl>
						<SelectedEquipmentPhoto
							data={data}
							mode={mode}
							selectedId={field.state.value}
						/>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
			<form.Subscribe selector={(state) => state.values.itemId}>
				{(selectedId) =>
					data.availableQuantityTypes.some((type) => type.id === selectedId) ? (
						<form.Field
							name="quantity"
							validators={{
								onSubmit: ({ value }) => quantityError(value, t),
							}}
						>
							{(field) => (
								<QuantityField field={field} pending={pending} t={t} />
							)}
						</form.Field>
					) : null
				}
			</form.Subscribe>
		</>
	);
}
function IssueSubjectField({
	form,
	data,
	mode,
	employeeId,
}: Omit<IssueFieldsProps, "pending">) {
	const { t } = useTranslate();
	return (
		<>
			{" "}
			<form.Field
				name="employeeId"
				validators={{
					onSubmit: ({ value }) =>
						!value
							? mode === "historical"
								? t(
										"settings.equipment.historical.employeeRequired",
										"Select a current or former employee.",
									)
								: t(
										"settings.equipment.handover.employeeRequired",
										"Select a current employee.",
									)
							: undefined,
				}}
			>
				{(field) => (
					<TFormItem>
						<TFormLabel required>
							{mode === "historical"
								? t(
										"settings.equipment.historical.employee",
										"Current or former employee",
									)
								: t("settings.equipment.handover.employee", "Current employee")}
						</TFormLabel>
						<TFormControl hasError={field.state.meta.errors.length > 0}>
							<EmployeeSingleSelect
								className="space-y-0"
								aria-label={
									mode === "historical"
										? t(
												"settings.equipment.historical.employee",
												"Current or former employee",
											)
										: t(
												"settings.equipment.handover.employee",
												"Current employee",
											)
								}
								value={field.state.value || null}
								onChange={(value) => {
									field.handleChange(value ?? "");
									form.setFieldValue("employmentPeriodId", "");
									form.setFieldValue("endingContext", "");
								}}
								onBlur={field.handleBlur}
								disabled={!!employeeId}
								placeholder={
									mode === "historical"
										? t(
												"settings.equipment.historical.selectEmployee",
												"Select a current or former employee…",
											)
										: t(
												"settings.equipment.handover.selectEmployee",
												"Select a current employee…",
											)
								}
								employees={data.employees
									.filter(
										(employee) =>
											mode === "historical" ||
											(!employee.former && employee.canIssue !== false),
									)
									.map((employee) =>
										toEquipmentPickerEmployee(employee, {
											former: employee.former,
										}),
									)}
							/>
						</TFormControl>
						<TFormMessage field={field} />
					</TFormItem>
				)}
			</form.Field>
		</>
	);
}
function IssueDateFields({
	form,
	data,
	mode,
	pending,
}: Omit<IssueFieldsProps, "employeeId">) {
	const { t } = useTranslate();
	return (
		<>
			{" "}
			{mode === "historical" ? (
				<form.Subscribe selector={(state) => state.values.employeeId}>
					{(subjectId) => {
						const periods = (data.employmentPeriods ?? []).filter(
							(period) => period.employeeId === subjectId,
						);
						return periods.length > 1 ? (
							<form.Field
								name="employmentPeriodId"
								validators={{
									onSubmit: ({ value }) =>
										!value
											? t(
													"settings.equipment.historical.periodRequired",
													"Select the original employment period.",
												)
											: undefined,
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel required>
											{t(
												"settings.equipment.historical.period",
												"Original employment period",
											)}
										</TFormLabel>
										<TFormControl hasError={field.state.meta.errors.length > 0}>
											<select
												aria-label={t(
													"settings.equipment.historical.period",
													"Original employment period",
												)}
												autoComplete="off"
												name={field.name}
												className={equipmentSelectClass}
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(event) =>
													field.handleChange(event.target.value)
												}
											>
												<option value="">
													{t(
														"settings.equipment.historical.selectPeriod",
														"Select the original employment period…",
													)}
												</option>
												{periods.map((period) => (
													<option key={period.id} value={period.id}>
														{period.startedOn ??
															t(
																"settings.equipment.historical.startUnknown",
																"Start unknown",
															)}{" "}
														–{" "}
														{period.endedOn ??
															t(
																"settings.equipment.historical.periodOpen",
																"Current period",
															)}
													</option>
												))}
											</select>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						) : null;
					}}
				</form.Subscribe>
			) : null}
			{mode === "historical" ? (
				<form.Subscribe
					selector={(state) => ({
						employeeId: state.values.employeeId,
						periodId: state.values.employmentPeriodId,
						unknownDate: state.values.unknownDate,
					})}
				>
					{({ employeeId, periodId, unknownDate }) => {
						const contexts = (data.historicalContexts ?? []).filter(
							(c) =>
								c.employeeId === employeeId &&
								(!periodId || c.employmentPeriodId === periodId),
						);
						return contexts.length > 1 ||
							(unknownDate && contexts.length > 0) ? (
							<form.Field
								name="endingContext"
								validators={{
									onSubmit: ({ value }) =>
										unknownDate && !value
											? t(
													"settings.equipment.historical.contextRequired",
													"Select the original ending or current employment context.",
												)
											: undefined,
								}}
							>
								{(field) => (
									<TFormItem>
										<TFormLabel>
											{t(
												"settings.equipment.historical.context",
												"Original ending or current context",
											)}
										</TFormLabel>
										<TFormControl hasError={field.state.meta.errors.length > 0}>
											<select
												className={equipmentSelectClass}
												name={field.name}
												value={field.state.value}
												disabled={pending}
												onBlur={field.handleBlur}
												onChange={(e) => field.handleChange(e.target.value)}
												aria-label={t(
													"settings.equipment.historical.context",
													"Original ending or current context",
												)}
											>
												<option value="">
													{t(
														"settings.equipment.historical.contextAutomatic",
														"Use known handover date, or select context…",
													)}
												</option>
												{contexts.map((c) => (
													<option
														key={`${c.employmentPeriodId}:${c.id}`}
														value={c.id}
													>
														{c.startedOn ??
															t(
																"settings.equipment.historical.startUnknown",
																"Start unknown",
															)}{" "}
														–{" "}
														{c.endedOn ??
															t(
																"settings.equipment.historical.periodOpen",
																"Current period",
															)}
													</option>
												))}
											</select>
										</TFormControl>
										<TFormMessage field={field} />
									</TFormItem>
								)}
							</form.Field>
						) : null;
					}}
				</form.Subscribe>
			) : null}
			{mode === "historical" ? (
				<form.Field name="unknownDate">
					{(field) => (
						<label className="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								name={field.name}
								checked={field.state.value}
								disabled={pending}
								onChange={(event) => {
									field.handleChange(event.target.checked);
									form.setFieldValue("actualDate", "");
								}}
							/>
							{t(
								"settings.equipment.historical.unknownDate",
								"Actual issue date is unknown",
							)}
						</label>
					)}
				</form.Field>
			) : null}
			<form.Subscribe selector={(state) => state.values.unknownDate}>
				{(unknown) =>
					mode === "historical" && unknown ? (
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.equipment.historical.unknownHelp",
								"The actual issue date will remain unknown; the entry date will not replace it.",
							)}
						</p>
					) : (
						<form.Field
							name="actualDate"
							validators={{
								onSubmit: ({ value }) =>
									mode === "historical" && form.getFieldValue("unknownDate")
										? undefined
										: actualDateError(value, data.today, t),
							}}
						>
							{(field) => (
								<ActualDateField
									field={field}
									today={data.today}
									pending={pending}
									t={t}
								/>
							)}
						</form.Field>
					)
				}
			</form.Subscribe>
		</>
	);
}
