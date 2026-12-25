"use client";

import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	KeyboardSensor,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
	arrayMove,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
	IconArchive,
	IconGripVertical,
	IconPencil,
	IconPlus,
	IconRestore,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useSearchParams } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";
import { changeCustomFields } from "@/app/[locale]/(app)/settings/custom-fields/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useServerDataState } from "@/hooks/use-server-data-state";
import {
	type CustomFieldChange,
	type CustomFieldEntity,
	MAX_ACTIVE_CUSTOM_FIELDS,
} from "@/lib/organization/custom-fields/definition-rules";
import type { CustomFieldDefinitionView } from "@/lib/organization/custom-fields/definitions";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { CustomFieldDialog } from "./custom-field-dialog";
import { CUSTOM_FIELD_REFUSALS, entityLabel, levelLabel, typeLabel } from "./custom-field-labels";

/**
 * A row's name and details beside its buttons. The name wraps in full, as touch
 * devices show no tooltip; the buttons move below it when it would get too narrow.
 */
const FIELD_TEXT = "min-w-0 grow basis-24";

export type RunCustomFieldChange = (change: CustomFieldChange) => Promise<boolean>;

/** `session` remounts the dialog each time it opens; `fieldId` null creates a field. */
type DialogState = {
	session: number;
	open: boolean;
	fieldId: string | null;
	field?: CustomFieldDefinitionView;
};

/** The server action's result, or null when the request itself failed. */
async function sendChange(change: CustomFieldChange) {
	try {
		return await changeCustomFields(change);
	} catch {
		return null;
	}
}

/** The `?tab=` value of each entity's tab. */
const TAB_OF_ENTITY: Record<CustomFieldEntity, string> = {
	employee: "employees",
	project: "projects",
	customer: "customers",
};

/** The tab named by `?tab=`; a missing, unknown or hidden tab opens Employees. */
function entityFromTab(
	value: string | null,
	entities: readonly CustomFieldEntity[],
): CustomFieldEntity {
	return entities.find((entity) => TAB_OF_ENTITY[entity] === value) ?? "employee";
}

/**
 * The custom fields settings (#817): one tab per entity, active fields in
 * drag-and-drop order, archived fields apart. Org admins only (page gate and
 * server actions). `entities` are the tabs shown: Projects and Customers only
 * with the projects module on. The active tab lives in the `tab` search param;
 * switching replaces the history entry.
 */
export function CustomFieldsSettings({
	entities,
	initialFields,
}: {
	entities: readonly CustomFieldEntity[];
	initialFields: CustomFieldDefinitionView[];
}) {
	const { t } = useTranslate();
	const searchParams = useSearchParams();
	const [fields, setFields] = useServerDataState(initialFields);
	const entity = entityFromTab(searchParams.get("tab"), entities);

	function selectTab(value: unknown) {
		const selected = entities.find((shown) => shown === value);
		if (selected === undefined) return;
		const params = new URLSearchParams(window.location.search);
		params.set("tab", TAB_OF_ENTITY[selected]);
		window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
	}
	const [dialog, setDialog] = useState<DialogState>({ session: 0, open: false, fieldId: null });
	const [pending, setPending] = useState(false);

	const runChange: RunCustomFieldChange = async (change) => {
		setPending(true);
		const result = await sendChange(change);
		setPending(false);
		if (result === null) {
			toast.error(t("settings.customFields.saveFailed", "The change could not be saved."));
			return false;
		}
		if (!result.success) {
			toast.error(
				actionErrorMessage(t, result, CUSTOM_FIELD_REFUSALS, [
					"settings.customFields.saveFailed",
					"The change could not be saved.",
				]),
			);
			return false;
		}
		setFields(result.data);
		return true;
	};

	const editedField = dialog.field;
	const openDialog = (fieldId: string | null) =>
		setDialog((current) => ({
			session: current.session + 1,
			open: true,
			fieldId,
			field: fields.find((field) => field.id === fieldId),
		}));

	return (
		<>
			<Tabs value={entity} onValueChange={selectTab} className="gap-4">
				<div className="max-w-full overflow-x-auto">
					<TabsList>
						{entities.map((value) => (
							<TabsTrigger key={value} value={value}>
								{entityLabel(t, value)}
							</TabsTrigger>
						))}
					</TabsList>
				</div>
				{entities.map((value) => (
					<TabsContent key={value} value={value}>
						<EntityFields
							entity={value}
							fields={fields.filter((field) => field.entity === value)}
							pending={pending}
							onAdd={() => openDialog(null)}
							onEdit={(fieldId) => openDialog(fieldId)}
							onReorder={(ordered) => {
								const previous = fields;
								setFields(
									fields.map((field) => {
										const position = ordered.indexOf(field.id);
										return position === -1 ? field : { ...field, position };
									}),
								);
								void runChange({ kind: "reorder", entity: value, fieldIds: ordered }).then((ok) => {
									if (!ok) setFields(previous);
								});
							}}
							runChange={runChange}
						/>
					</TabsContent>
				))}
			</Tabs>
			<CustomFieldDialog
				key={dialog.session}
				open={dialog.open && (dialog.fieldId === null || editedField !== undefined)}
				onOpenChange={(open) => {
					if (!open) setDialog((current) => ({ ...current, open: false }));
				}}
				entity={entity}
				field={editedField}
				pending={pending}
				runChange={runChange}
			/>
		</>
	);
}

function EntityFields({
	entity,
	fields,
	pending,
	onAdd,
	onEdit,
	onReorder,
	runChange,
}: {
	entity: CustomFieldEntity;
	fields: CustomFieldDefinitionView[];
	pending: boolean;
	onAdd: () => void;
	onEdit: (fieldId: string) => void;
	onReorder: (orderedIds: string[]) => void;
	runChange: RunCustomFieldChange;
}) {
	const { t } = useTranslate();
	const dndId = useId();
	const active = fields.filter((field) => !field.archived).sort((a, b) => a.position - b.position);
	const archived = fields.filter((field) => field.archived);
	const atCap = active.length >= MAX_ACTIVE_CUSTOM_FIELDS;
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);

	function handleDragEnd(event: DragEndEvent) {
		const { active: dragged, over } = event;
		if (!over || dragged.id === over.id) return;
		const ids = active.map((field) => field.id);
		const from = ids.indexOf(String(dragged.id));
		const to = ids.indexOf(String(over.id));
		if (from === -1 || to === -1) return;
		onReorder(arrayMove(ids, from, to));
	}

	return (
		<section aria-label={entityLabel(t, entity)}>
			<Card layout="split">
				<CardHeader>
					<CardTitle>{entityLabel(t, entity)}</CardTitle>
					<CardDescription>
						{t("settings.customFields.activeCount", "{count} of {max} active fields", {
							count: active.length,
							max: MAX_ACTIVE_CUSTOM_FIELDS,
						})}
					</CardDescription>
					<CardAction>
						<Button type="button" size="sm" onClick={onAdd} disabled={atCap || pending}>
							<IconPlus aria-hidden="true" className="size-4" />
							{t("settings.customFields.add", "Add custom field")}
						</Button>
					</CardAction>
				</CardHeader>
				<CardContent className="space-y-4">
					{atCap ? (
						<p className="text-sm text-muted-foreground">
							{t(
								"settings.customFields.capReached",
								"Each record type can have at most 25 active custom fields. Archive one to add another.",
							)}
						</p>
					) : null}

					{active.length === 0 ? (
						<p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
							{t("settings.customFields.empty", "No custom fields yet.")}
						</p>
					) : (
						<DndContext
							id={dndId}
							sensors={sensors}
							collisionDetection={closestCenter}
							modifiers={[restrictToVerticalAxis]}
							onDragEnd={handleDragEnd}
						>
							<SortableContext
								items={active.map((field) => field.id)}
								strategy={verticalListSortingStrategy}
							>
								<ul
									aria-label={t("settings.customFields.activeList", "Active custom fields")}
									className="divide-y rounded-lg border"
								>
									{active.map((field) => (
										<SortableFieldRow
											key={field.id}
											field={field}
											pending={pending}
											onEdit={() => onEdit(field.id)}
											onArchive={() => void runChange({ kind: "archive", fieldId: field.id })}
										/>
									))}
								</ul>
							</SortableContext>
						</DndContext>
					)}

					{archived.length > 0 ? (
						<div className="space-y-2">
							<h2 className="text-sm font-medium">
								{t("settings.customFields.archivedTitle", "Archived")}
							</h2>
							<ul
								aria-label={t("settings.customFields.archivedList", "Archived custom fields")}
								className="divide-y rounded-lg border"
							>
								{archived.map((field) => (
									<li key={field.id} className="flex flex-wrap items-center gap-3 p-3">
										<div className={FIELD_TEXT}>
											<p className="wrap-anywhere font-medium text-muted-foreground">
												{field.name}
											</p>
											<p className="text-xs text-muted-foreground">{typeLabel(t, field.type)}</p>
										</div>
										<Button
											type="button"
											variant="outline"
											size="sm"
											className="ml-auto max-w-full"
											disabled={pending}
											onClick={() => void runChange({ kind: "restore", fieldId: field.id })}
											aria-label={t("settings.customFields.restoreField", "Restore {name}", {
												name: field.name,
											})}
										>
											<IconRestore aria-hidden="true" className="size-4" />
											{t("settings.customFields.restore", "Restore")}
										</Button>
									</li>
								))}
							</ul>
						</div>
					) : null}
				</CardContent>
			</Card>
		</section>
	);
}

function SortableFieldRow({
	field,
	pending,
	onEdit,
	onArchive,
}: {
	field: CustomFieldDefinitionView;
	pending: boolean;
	onEdit: () => void;
	onArchive: () => void;
}) {
	const { t } = useTranslate();
	const {
		attributes,
		listeners,
		setNodeRef,
		setActivatorNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id: field.id });

	return (
		<li
			ref={setNodeRef}
			style={{ transform: CSS.Transform.toString(transform), transition }}
			className={`flex flex-wrap items-center gap-2 bg-card p-3 first:rounded-t-lg last:rounded-b-lg sm:gap-3 ${isDragging ? "relative z-10 shadow-md" : ""}`}
		>
			<button
				type="button"
				ref={setActivatorNodeRef}
				className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted focus-visible:outline-2"
				aria-label={t("settings.customFields.reorderField", "Reorder {name}", { name: field.name })}
				{...attributes}
				{...listeners}
			>
				<IconGripVertical aria-hidden="true" className="size-4" />
			</button>
			<div className={`${FIELD_TEXT} space-y-1`}>
				<div className="flex flex-wrap items-center gap-2">
					<span
						data-testid="custom-field-name"
						className="min-w-0 max-w-full wrap-anywhere font-medium"
					>
						{field.name}
					</span>
					<Badge variant="secondary">{typeLabel(t, field.type)}</Badge>
					{field.required ? (
						<Badge variant="outline">{t("settings.customFields.required", "Required")}</Badge>
					) : null}
					{field.tracked ? (
						<Badge variant="outline">{t("settings.customFields.tracked", "Tracked")}</Badge>
					) : null}
				</div>
				<p className="text-xs text-muted-foreground">
					{t(
						"settings.customFields.accessSummary",
						"Visible to: {visibility} · Edited by: {edit}",
						{
							visibility: levelLabel(t, field.visibility),
							edit: levelLabel(t, field.editLevel),
						},
					)}
				</p>
			</div>
			<div className="ml-auto flex items-center gap-2 sm:gap-3">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={pending}
					onClick={onEdit}
					aria-label={t("settings.customFields.editField", "Edit {name}", { name: field.name })}
				>
					<IconPencil aria-hidden="true" className="size-4" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={pending}
					onClick={onArchive}
					aria-label={t("settings.customFields.archiveField", "Archive {name}", {
						name: field.name,
					})}
				>
					<IconArchive aria-hidden="true" className="size-4" />
				</Button>
			</div>
		</li>
	);
}
