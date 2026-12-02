"use client";
import { useTranslate } from "@tolgee/react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EQUIPMENT_REFUSALS } from "@/components/settings/equipment/equipment-refusals";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Button } from "@/components/ui/button";
import { changeEquipment, getEquipmentAssignment } from "@/lib/organization/equipment/actions";
import type {
	EquipmentAssignmentView,
	EquipmentChange,
	EquipmentView,
} from "@/lib/organization/equipment/contracts";
import type { EquipmentHandoutPdfLanguage } from "@/lib/organization/equipment/handout-contracts";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { useRouter } from "@/navigation";
import {
	CorrectionEditor,
	type CorrectionTarget,
} from "./equipment-corrections";
import { ReceiveAccessoriesForm } from "./equipment-assignment-accessories";
import { CloseReturnForm, ReceiveExceptionForm } from "./equipment-exceptions";
import { EquipmentFormErrorContext } from "./equipment-form-error-context";
import { EquipmentHandoutForm } from "./equipment-handout";
import { HandoutPdfPrint } from "./equipment-handout-print";
import {
	HistoricalEquipmentForm,
	IssueEquipmentForm,
	ReceiveEquipmentForm,
	type SubmitHandover,
} from "./equipment-handovers";
import { TransferEquipmentForm } from "./equipment-transfer";

type Translate = ReturnType<typeof useTranslate>["t"];

function savedMessage(kind: EquipmentChange["kind"], t: Translate) {
	switch (kind) {
		case "place_case_hold":
		case "release_case_hold":
			return t("settings.equipment.retention.saved", "Case hold updated.");
		case "correct_issue":
		case "correct_receipt":
		case "correct_exception":
		case "correct_transfer":
			return t("settings.equipment.correction.saved", "Amendment recorded.");
		case "close_return":
		case "receive_exception":
			return t(
				"settings.equipment.exception.saved",
				"Equipment action recorded.",
			);
		default:
			return t("settings.equipment.handover.saved", "Handover recorded.");
	}
}

/**
 * Runs one equipment command: direct callers keep toast feedback, while a form may
 * present its own error. A recorded command refreshes the server read.
 * It resolves `true` only when the command was recorded,
 * so a refused or uncertain command leaves its form open with the same values (and
 * the same request identity) for review or retry.
 */
export function useEquipmentSubmit() {
	const { t } = useTranslate();
	const router = useRouter();
	const [pending, setPending] = useState(false);
	const submit = useCallback(
		async (
			change: Exclude<EquipmentChange, { kind: "issue_handout" }>,
			onError: (message: string) => void = toast.error,
		) => {
			const failed = () =>
				onError(
					t(
						"settings.equipment.handover.failed",
						"The handover could not be confirmed. Retry the unchanged form or reload equipment to check its history.",
					),
				);
			setPending(true);
			// No `finally`: React Compiler cannot lower it.
			let recorded: false | { id: string } = false;
			try {
				const result = await changeEquipment(change);
				if (!result.success) {
					failed();
				} else if (!result.data.ok) {
					onError(
						actionErrorMessage(
							t,
							{ refusal: result.data.reason },
							EQUIPMENT_REFUSALS,
						),
					);
				} else {
					toast.success(savedMessage(change.kind, t));
					router.refresh();
					recorded = { id: result.data.id };
				}
			} catch {
				failed();
			}
			setPending(false);
			return recorded;
		},
		[router, t],
	);
	return { submit, pending };
}

export type EquipmentPanelSelection =
	| { kind: "issue"; employeeId?: string; itemId?: string }
	| { kind: "historical"; employeeId?: string }
	/** Several lines for one employee in one equipment handout (#2174). */
	| { kind: "handout"; employeeId?: string }
	| { kind: "receipt"; assignmentId: string }
	/** Owed accessories received on their own (#2170). */
	| { kind: "accessory_receipt"; assignmentId: string }
	| { kind: "transfer"; assignmentId: string }
	| { kind: "closure"; assignmentId: string }
	| { kind: "exception_receipt"; assignmentId: string; exceptionId: string }
	| { kind: "correction"; assignmentId: string; target: CorrectionTarget }
	/** A single issue was just recorded: offer its handout PDF (#2168). */
	| { kind: "issued"; assignmentId: string };

/** The single issues whose new handout the panel offers to print right away. */
const ISSUE_KINDS: ReadonlySet<EquipmentChange["kind"]> = new Set([
	"issue_individual",
	"issue_quantity",
	"register_and_issue_individual",
]);

/** Whether the reader may transfer this assignment to someone else in scope. */
export function canTransfer(
	data: EquipmentView,
	assignment: EquipmentAssignmentView,
) {
	return (
		data.canManage &&
		!!assignment.transfer &&
		data.employees.some(
			(employee) =>
				!employee.former &&
				employee.canIssue !== false &&
				employee.id !== assignment.employeeId,
		)
	);
}

/** Issuance needs setup, retention and something to issue; former employees only get historical records. */
export function issuanceAvailability(data: EquipmentView, employeeId?: string) {
	const employee = employeeId
		? data.employees.find((candidate) => candidate.id === employeeId)
		: undefined;
	const hasIssuableEquipment =
		data.availableItems.length > 0 ||
		data.availableQuantityTypes.length > 0 ||
		data.registrationTypes.length > 0;
	const canRecordHistorical =
		data.canManage &&
		data.policyConfigured &&
		(hasIssuableEquipment || (data.historicalItems?.length ?? 0) > 0) &&
		(!employeeId || !!employee);
	const canIssue =
		data.canManage &&
		data.policyConfigured &&
		hasIssuableEquipment &&
		(!employeeId ||
			(employee?.former === false && employee.canIssue !== false));
	return { canIssue, canRecordHistorical, employee };
}

/**
 * One action panel for every assignment form of a page. `open` picks the form;
 * a recorded command closes it and the page reloads its read.
 */
export function useEquipmentPanels(data: EquipmentView) {
	const { submit, pending } = useEquipmentSubmit();
	const [error, setError] = useState<string | null>(null);
	const [selection, setSelection] = useState<EquipmentPanelSelection | null>(
		null,
	);
	// Keep the closing form on screen while the panel animates out.
	const [shown, setShown] = useState(selection);
	if (selection && selection !== shown) setShown(selection);
	const close = useCallback(() => {
		setError(null);
		setSelection(null);
	}, []);
	const open = useCallback((next: EquipmentPanelSelection | null) => {
		setError(null);
		setSelection(next);
	}, []);
	const run: SubmitHandover = useCallback(
		async (change) => {
			setError(null);
			const saved = await submit(change, setError);
			if (saved)
				setSelection(
					ISSUE_KINDS.has(change.kind) ? { kind: "issued", assignmentId: saved.id } : null,
				);
			return saved;
		},
		[submit],
	);
	const panel = (
		<ActionPanel
			open={!!selection}
			onOpenChange={(open) => {
				if (!open && !pending) close();
			}}
		>
			<ActionPanelContent size={shown ? panelSize(shown) : "default"}>
				<EquipmentFormErrorContext value={error}>
					{shown ? (
						<PanelForm
							data={data}
							selection={shown}
							submit={run}
							pending={pending}
							onCancel={close}
							onIssued={(assignmentId) => setSelection({ kind: "issued", assignmentId })}
						/>
					) : null}
				</EquipmentFormErrorContext>
			</ActionPanelContent>
		</ActionPanel>
	);
	return { open, panel, pending, submit };
}

function panelSize(selection: EquipmentPanelSelection) {
	switch (selection.kind) {
		case "receipt":
		case "accessory_receipt":
		case "closure":
		case "exception_receipt":
		case "issued":
			return "compact" as const;
		default:
			return "default" as const;
	}
}

type PanelActions = {
	submit: SubmitHandover;
	pending: boolean;
	onCancel: () => void;
};

type IssuanceSelection = Extract<
	EquipmentPanelSelection,
	{ kind: "issue" | "historical" }
>;
type AssignmentSelection = Exclude<
	EquipmentPanelSelection,
	IssuanceSelection | { kind: "handout" | "issued" }
>;

type IssuedHandout = { handoutId: string; language: EquipmentHandoutPdfLanguage };

/**
 * The new assignment's handout. The page's own read may not list it, since
 * overview filters apply there, so it is read by its assignment, which no
 * filter narrows. `null` while loading, `false` when it cannot be read.
 */
function useIssuedHandout(assignmentId: string): IssuedHandout | null | false {
	const [handout, setHandout] = useState<IssuedHandout | null | false>(null);
	useEffect(() => {
		let current = true;
		getEquipmentAssignment(assignmentId)
			.then((result) => {
				const assignment = result.success
					? result.data.assignments.find((candidate) => candidate.id === assignmentId)
					: undefined;
				if (current)
					setHandout(
						assignment?.handoutId
							? { handoutId: assignment.handoutId, language: assignment.handoutLanguage }
							: false,
					);
			})
			.catch(() => {
				if (current) setHandout(false);
			});
		return () => {
			current = false;
		};
	}, [assignmentId]);
	return handout;
}

/** After a single issue: the new handout's PDF for the employee to sign. */
function IssuedPanel({ assignmentId, onDone }: { assignmentId: string; onDone: () => void }) {
	const { t } = useTranslate();
	const handout = useIssuedHandout(assignmentId);
	return (
		<>
			<ActionPanelHeader>
				<ActionPanelTitle>{t("settings.equipment.handoutPdf.issued", "Equipment issued")}</ActionPanelTitle>
				<ActionPanelDescription>
					{t(
						"settings.equipment.handoutPdf.issuedHelp",
						"Print the handout PDF for the employee to sign.",
					)}
				</ActionPanelDescription>
			</ActionPanelHeader>
			{handout ? (
				<HandoutPdfPrint
					handoutId={handout.handoutId}
					defaultLanguage={handout.language}
					onDone={onDone}
					cancelLabel={t("settings.equipment.handoutPdf.done", "Done")}
				/>
			) : (
				<>
					<ActionPanelBody>
						<p className="text-sm text-muted-foreground" role="status">
							{handout === null
								? t("settings.equipment.handoutPdf.loading", "Loading the handout…")
								: t(
										"settings.equipment.handoutPdf.later",
										"The handout PDF can be printed later from the assignment.",
									)}
						</p>
					</ActionPanelBody>
					<ActionPanelFooter>
						<Button variant="outline" onClick={onDone}>
							{t("settings.equipment.handoutPdf.done", "Done")}
						</Button>
					</ActionPanelFooter>
				</>
			)}
		</>
	);
}

function PanelForm({
	data,
	selection,
	submit,
	pending,
	onCancel,
	onIssued,
}: PanelActions & {
	data: EquipmentView;
	selection: EquipmentPanelSelection;
	/** A handout was recorded: offer its PDF through its first assignment. */
	onIssued: (assignmentId: string) => void;
}) {
	const actions = { submit, pending, onCancel };
	if (selection.kind === "issued")
		return <IssuedPanel assignmentId={selection.assignmentId} onDone={onCancel} />;
	if (selection.kind === "handout")
		return issuanceAvailability(data, selection.employeeId).canIssue ? (
			<EquipmentHandoutForm
				data={data}
				employeeId={selection.employeeId}
				onIssued={onIssued}
				onCancel={onCancel}
			/>
		) : null;
	if (selection.kind === "issue" || selection.kind === "historical")
		return (
			<IssuancePanelForm data={data} selection={selection} actions={actions} />
		);
	return (
		<AssignmentPanelForm data={data} selection={selection} actions={actions} />
	);
}

/** Issuing or recording a historical handover, when the reader still may. */
function IssuancePanelForm({
	data,
	selection,
	actions,
}: {
	data: EquipmentView;
	selection: IssuanceSelection;
	actions: PanelActions;
}) {
	const { canIssue, canRecordHistorical } = issuanceAvailability(
		data,
		selection.employeeId,
	);
	const issuanceKey = [...data.availableItems, ...data.availableQuantityTypes]
		.map((item) => `${item.id}:${item.revision}`)
		.join(",");
	if (selection.kind === "issue")
		return canIssue ? (
			<IssueEquipmentForm
				key={issuanceKey}
				data={data}
				employeeId={selection.employeeId}
				itemId={selection.itemId}
				{...actions}
			/>
		) : null;
	return canRecordHistorical ? (
		<HistoricalEquipmentForm
			key={issuanceKey}
			data={data}
			employeeId={selection.employeeId}
			{...actions}
		/>
	) : null;
}

/** A command on one assignment, when it still offers that command. */
function AssignmentPanelForm({
	data,
	selection,
	actions,
}: {
	data: EquipmentView;
	selection: AssignmentSelection;
	actions: PanelActions;
}) {
	const assignment = data.assignments.find(
		(candidate) => candidate.id === selection.assignmentId,
	);
	if (!assignment) return null;
	const key = `${assignment.id}:${assignment.revision}`;
	switch (selection.kind) {
		case "receipt":
			return assignment.canReceive ? (
				<ReceiveEquipmentForm
					key={key}
					assignment={assignment}
					timezone={data.timezone}
					today={data.today}
					{...actions}
				/>
			) : null;
		case "accessory_receipt":
			return assignment.canReceiveAccessories ? (
				<ReceiveAccessoriesForm
					key={key}
					assignment={assignment}
					timezone={data.timezone}
					today={data.today}
					{...actions}
				/>
			) : null;
		case "transfer":
			return canTransfer(data, assignment) ? (
				<TransferEquipmentForm
					key={`${key}:${assignment.transfer?.expectedIssuanceRevision}`}
					assignment={assignment}
					data={data}
					{...actions}
				/>
			) : null;
		case "closure":
			return assignment.canCloseException ? (
				<CloseReturnForm key={key} assignment={assignment} {...actions} />
			) : null;
		case "exception_receipt":
			return (
				<ExceptionReceiptPanelForm
					data={data}
					assignment={assignment}
					exceptionId={selection.exceptionId}
					actions={actions}
				/>
			);
		case "correction":
			return (
				<CorrectionEditor
					assignment={{
						...assignment,
						canCorrect: data.canManage && assignment.canCorrect,
						canCorrectReceipt: data.canManage && assignment.canCorrectReceipt,
						canCorrectException:
							data.canManage && assignment.canCorrectException,
					}}
					selection={selection.target}
					today={data.today}
					timezone={data.timezone}
					{...actions}
				/>
			);
	}
}

/** Receiving a return exception's items, while that exception can still receive. */
function ExceptionReceiptPanelForm({
	data,
	assignment,
	exceptionId,
	actions,
}: {
	data: EquipmentView;
	assignment: EquipmentAssignmentView;
	exceptionId: string;
	actions: PanelActions;
}) {
	// The decision on the item or quantity, or on an accessory line (#2171).
	const exception = [...assignment.exceptions, ...assignment.accessoryExceptions].find(
		(candidate) => candidate.id === exceptionId && candidate.canReceive,
	);
	return exception ? (
		<ReceiveExceptionForm
			key={`${assignment.id}:${assignment.revision}:${exception.id}`}
			assignment={assignment}
			exception={exception}
			today={data.today}
			timezone={data.timezone}
			{...actions}
		/>
	) : null;
}
