"use client";

import {
	IconCheck,
	IconLoader2,
	IconPlayerPause,
	IconPlayerPlay,
	IconPlayerStop,
	IconRefresh,
	IconX,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
	ClockCaptureControls,
	type ClockCaptureMode,
} from "@/components/offline/offline-capture-actions";
import { useUserTimezone } from "@/components/providers/user-preferences-provider";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/auth-client";
import {
	type BookedProjectTask,
	projectTaskRefusalMessage,
} from "@/lib/projects/project-task-model";
import { isTaskRequirementActive } from "@/lib/projects/task-requirement";
import type { AssignedProject } from "@/lib/query/use-assigned-projects";
import { useElapsedTimer, useTimeClock } from "@/lib/query/use-time-clock";
import { namedTaskId, taskIdToSend } from "@/lib/time-tracking/task-attribution";
import { formatDurationWithSeconds } from "@/lib/time-tracking/time-utils";
import type { WorkLocationType } from "@/lib/time-tracking/work-location";
import { getTimeFormatDateTimeOptions, type TimeFormat } from "@/lib/user-preferences/time-format";
import { showAppendReviewRequiredToast } from "./append-review-toast";
import { billableChoice } from "./billable-choice";
import { BillableWorkSwitch } from "./billable-work-switch";
import {
	BreakConnectionNote,
	HeaderStartBreakButton,
	OnBreakActions,
	StartBreakButton,
} from "./break-in-progress-actions";
import { breakInProgressHandlers } from "./break-in-progress-handlers";
import { BreakInProgressNotice } from "./break-in-progress-notice";
import { toastClockCommandError } from "./clock-command-error-toast";
import { ClockConnectionNotice } from "./clock-connection-notice";
import { showClockOutWarnings } from "./clock-out-warnings";
import { WorkLocationField } from "./clock-in-out-widget-parts";
import {
	BreakVehicleReading,
	ClockInVehicleUse,
	ClockOutVehicleUse,
	type ClockVehicleUseState,
	useClockVehicleUse,
} from "./clock-vehicle-use";
import { warnVehicleUseLeftOut } from "./clock-vehicle-use-notice";
import { ProjectSelectorView } from "./project-selector";
import { QuickBreakPopover } from "./quick-break-popover";
import { showSavedClockToast } from "./saved-clock-toast";
import { TaskSelectorView } from "./task-selector";
import type { WorkCategory } from "./use-available-work-categories";
import { useHeaderClockTimezone } from "./use-header-clock-timezone";
import { useQuickBreakHandler } from "./use-quick-break-handler";
import { useTimeClockPopoverState } from "./use-time-clock-popover-state";
import { WorkCategorySelectorView } from "./work-category-selector";

type Translate = ReturnType<typeof useTranslate>["t"];

interface ClockOutNotesViewProps {
	isUpdatingNotes: boolean;
	notesText: string;
	onDismiss: () => void;
	onNotesChange: (value: string) => void;
	onSave: () => void;
	t: Translate;
}

function ClockOutNotesView({
	isUpdatingNotes,
	notesText,
	onDismiss,
	onNotesChange,
	onSave,
	t,
}: ClockOutNotesViewProps) {
	return (
		<div className="flex flex-col gap-3 transition-[opacity,transform] animate-in fade-in slide-in-from-top-2 duration-200">
			<div className="font-medium">
				{t("timeTracking.clockedOutSuccess", "You've clocked out!")}
			</div>
			<div className="text-sm text-muted-foreground">
				{t("timeTracking.addNotePrompt", "Add a note about your work (optional)")}
			</div>
			<Textarea
				name="notes"
				autoComplete="off"
				placeholder={t("timeTracking.notesPlaceholder", "What did you work on?")}
				value={notesText}
				onChange={(event) => onNotesChange(event.target.value)}
				rows={3}
				className="resize-none"
			/>
			<div className="flex gap-2">
				<Button size="sm" onClick={onSave} disabled={isUpdatingNotes} className="flex-1">
					{isUpdatingNotes ? (
						<IconLoader2 className="size-4 animate-spin" />
					) : (
						<IconCheck className="size-4" />
					)}
					{t("common.save", "Save")}
				</Button>
				<Button size="sm" variant="outline" onClick={onDismiss} disabled={isUpdatingNotes}>
					<IconX className="size-4" />
					{t("common.skip", "Skip")}
				</Button>
			</div>
		</div>
	);
}

interface ClockControlsViewProps {
	captureMode: ClockCaptureMode;
	/** The last clock command needs a connection in this organization (#845). */
	connectionRequired: boolean;
	onClockIn: () => Promise<void>;
	onClockOut: () => Promise<void>;
	activeStartTime: string | Date | null;
	/** An open break in progress (#861), read-only. */
	breakInProgress: { since: Date; zone: string | null } | null;
	timeFormat: TimeFormat;
	elapsedSeconds: number;
	employeeId: string | null | undefined;
	isClockedIn: boolean;
	isClockingOut: boolean;
	isMutating: boolean;
	onClockAction: () => void;
	onProjectChange: (value: string | undefined) => void;
	billable: boolean | undefined;
	onBillableChange: (value: boolean) => void;
	onTaskChange: (value: string | undefined) => void;
	onWorkCategoryChange: (value: string | undefined) => void;
	onWorkLocationChange: (value: WorkLocationType) => void;
	projects: AssignedProject[];
	projectsIsError: boolean;
	projectsIsLoading: boolean;
	onProjectsRetry: () => void;
	selectedProjectId: string | undefined;
	selectedTaskId: string | undefined;
	/** The running work's task (#874), shown while its project is chosen. */
	currentTask: BookedProjectTask | null;
	selectedWorkCategoryId: string | undefined;
	t: Translate;
	timeFormatter: Intl.DateTimeFormat;
	workCategories: WorkCategory[];
	workCategoriesIsError: boolean;
	workCategoriesIsLoading: boolean;
	onWorkCategoriesRetry: () => void;
	workLocationType: WorkLocationType;
	/** Vehicle use asked at this clock event (#1122). */
	vehicleUse: ClockVehicleUseState;
	/** The chosen project requires a task and none is chosen or kept (#884). */
	clockOutNeedsTask: boolean;
	/** Start Break and Resume (#888); online only. */
	onStartBreak: () => void;
	onResumeBreak: () => void;
	isStartingBreak: boolean;
	isResumingBreak: boolean;
	isOffline: boolean;
}

function ActiveClockSummary({
	activeStartTime,
	breakInProgress,
	elapsedSeconds,
	t,
	timeFormat,
	timeFormatter,
}: Pick<
	ClockControlsViewProps,
	"breakInProgress" | "elapsedSeconds" | "t" | "timeFormat" | "timeFormatter"
> & { activeStartTime: string | Date }) {
	return (
		<div className="flex flex-col gap-1">
			<div className="font-bold text-2xl tabular-nums">
				{formatDurationWithSeconds(elapsedSeconds)}
			</div>
			<div className="text-muted-foreground text-sm">
				{t("timeTracking.startedAt", "Started at")}{" "}
				{timeFormatter.format(new Date(activeStartTime))}
			</div>
			{breakInProgress ? (
				<BreakInProgressNotice
					since={breakInProgress.since}
					zone={breakInProgress.zone}
					timeFormat={timeFormat}
				/>
			) : null}
		</div>
	);
}

function ClockBookingChoices({
	billable,
	captureMode,
	currentTask,
	employeeId,
	isMutating,
	onBillableChange,
	onProjectChange,
	onTaskChange,
	onWorkCategoryChange,
	projects,
	projectsIsError,
	projectsIsLoading,
	onProjectsRetry,
	selectedProjectId,
	selectedTaskId,
	selectedWorkCategoryId,
	workCategories,
	workCategoriesIsError,
	workCategoriesIsLoading,
	onWorkCategoriesRetry,
}: Pick<
	ClockControlsViewProps,
	| "billable"
	| "captureMode"
	| "currentTask"
	| "employeeId"
	| "isMutating"
	| "onBillableChange"
	| "onProjectChange"
	| "onTaskChange"
	| "onWorkCategoryChange"
	| "projects"
	| "projectsIsError"
	| "projectsIsLoading"
	| "onProjectsRetry"
	| "selectedProjectId"
	| "selectedTaskId"
	| "selectedWorkCategoryId"
	| "workCategories"
	| "workCategoriesIsError"
	| "workCategoriesIsLoading"
	| "onWorkCategoriesRetry"
>) {
	return (
		<>
			<ProjectSelectorView
				value={selectedProjectId}
				onValueChange={onProjectChange}
				disabled={isMutating}
				projects={projects}
				isLoading={projectsIsLoading}
				isError={projectsIsError}
				onRetry={onProjectsRetry}
			/>
			{/* Server and frozen clock-outs carry a task; the legacy review queue keeps the project only. */}
			{captureMode !== "local-review" && !projectsIsLoading && !projectsIsError && (
				<TaskSelectorView
					projectId={selectedProjectId}
					projects={projects}
					value={selectedTaskId}
					onValueChange={onTaskChange}
					currentTask={currentTask}
					disabled={isMutating}
				/>
			)}
			<BillableWorkSwitch
				choice={billableChoice({
					project: projects.find((project) => project.id === selectedProjectId),
					explicit: billable,
				})}
				onChange={onBillableChange}
				disabled={isMutating}
			/>
			{employeeId && (
				<WorkCategorySelectorView
					employeeId={employeeId}
					value={selectedWorkCategoryId}
					onValueChange={onWorkCategoryChange}
					disabled={isMutating}
					categories={workCategories}
					isLoading={workCategoriesIsLoading}
					isError={workCategoriesIsError}
					onRetry={onWorkCategoriesRetry}
				/>
			)}
		</>
	);
}

function ClockVehicleUseField({
	captureMode,
	isClockedIn,
	isMutating,
	t,
	vehicleUse,
}: Pick<
	ClockControlsViewProps,
	"captureMode" | "isClockedIn" | "isMutating" | "t" | "vehicleUse"
>) {
	// The legacy review queue keeps no vehicle use; it carries no attribution beyond a project.
	if (captureMode === "local-review") return null;
	return isClockedIn ? (
		<ClockOutVehicleUse state={vehicleUse} disabled={isMutating} t={t} />
	) : (
		<ClockInVehicleUse state={vehicleUse} disabled={isMutating} t={t} />
	);
}

function ClockControlsView(props: ClockControlsViewProps) {
	const {
		captureMode,
		connectionRequired,
		activeStartTime,
		isClockedIn,
		onWorkLocationChange,
		t,
		workLocationType,
	} = props;
	// Offline controls cannot trust the last server status, so both ends stay open.
	const isLocalCapture = captureMode !== "server";
	const showBookingChoices = isClockedIn || isLocalCapture;
	return (
		<>
			<div className="font-medium">
				{props.breakInProgress
					? t("timeTracking.breakInProgress.description", "You're on a break")
					: isClockedIn
						? t("timeTracking.currentlyClockedIn", "You're currently clocked in")
						: t("timeTracking.readyToClockIn", "Ready to start working?")}
			</div>
			{isClockedIn && activeStartTime && (
				<ActiveClockSummary {...props} activeStartTime={activeStartTime} />
			)}
			{showBookingChoices && <ClockBookingChoices {...props} />}
			{(!isClockedIn || isLocalCapture) && (
				<WorkLocationField value={workLocationType} onChange={onWorkLocationChange} t={t} />
			)}
			<ClockVehicleUseField {...props} />
			<ClockConnectionNotice show={connectionRequired} />
			<ClockActionButtons {...props} />
			<BreakConnectionNote show={props.isOffline && isClockedIn} t={t} />
		</>
	);
}

function selectedClockTask(
	currentTask: BookedProjectTask | null,
	projectId: string | undefined,
	selectedTaskId: string | null | undefined,
) {
	if (selectedTaskId === undefined && currentTask && currentTask.projectId === projectId)
		return currentTask.id;
	return selectedTaskId ?? undefined;
}

function useTimeClockPopoverController({ timeFormat = "24h" }: { timeFormat?: TimeFormat }) {
	const { t } = useTranslate();
	const locale = useLocale();
	const timezone = useUserTimezone();
	const [open, setOpen] = useState(false);
	const [choicesIntent, setChoicesIntent] = useState(false);
	const choicesEnabled = open || choicesIntent;
	const timeFormatter = Intl.DateTimeFormat(locale, {
		...getTimeFormatDateTimeOptions(timeFormat),
		timeZone: timezone,
	});

	const {
		hasEmployee,
		employeeId,
		isClockedIn,
		activeWorkPeriod,
		isLoading,
		isPending,
		isError,
		isFetching,
		refetchStatus,
		clockIn,
		clockOut,
		addBreak,
		startBreak,
		resumeBreak,
		updateNotes,
		isClockingOut,
		isAddingBreak,
		isStartingBreak,
		isResumingBreak,
		isUpdatingNotes,
		isMutating,
		isOffline,
		captureMode,
		connectionRequired,
	} = useTimeClock();
	const { data: session } = useSession();
	const timezoneConfirmation = useHeaderClockTimezone({
		scope: `${session?.user.id}:${session?.session.activeOrganizationId}:${employeeId}:${activeWorkPeriod?.id ?? "stopped"}`,
		savedTimezone: timezone,
		isOffline,
	});
	const { uiState, dispatch, assignedProjects, availableWorkCategories } = useTimeClockPopoverState(
		{ employeeId, isClockedIn, choicesEnabled },
	);
	const vehicleUse = useClockVehicleUse({
		enabled: hasEmployee,
		choicesEnabled,
	});
	const handleAddBreak = useQuickBreakHandler(addBreak, t, vehicleUse);
	const { handleStartBreak, handleResumeBreak } = breakInProgressHandlers(
		{ startBreak, resumeBreak },
		t,
	);
	const isOnBreak = isClockedIn && Boolean(activeWorkPeriod?.breakStartedAt);

	// The running work's task shows while its project is chosen and no other choice
	// was made; the clock-out then keeps it (#874).
	const currentTask = isClockedIn ? (activeWorkPeriod?.currentTask ?? null) : null;
	const shownTaskId = selectedClockTask(
		currentTask,
		uiState.selectedProjectId,
		uiState.selectedTaskId,
	);
	// A project with an active task requirement holds a server clock-out until a
	// task is chosen or kept (#884); the server refusal stays the backstop. A
	// clock-out saved on this device is accepted without one, and so is a break.
	const chosenProject = assignedProjects.projects.find(
		(project) => project.id === uiState.selectedProjectId,
	);
	const clockOutNeedsTask =
		isClockedIn &&
		captureMode === "server" &&
		chosenProject !== undefined &&
		isTaskRequirementActive({
			requiresTask: chosenProject.requiresTask,
			hasOpenTask: chosenProject.tasks.length > 0,
		}) &&
		!shownTaskId;

	// Separate timer hook to isolate per-second re-renders to this component only
	const elapsedSeconds = useElapsedTimer(activeWorkPeriod?.startTime ?? null);

	const submitClockIn = async (browserTimezone: string | null) => {
		// Vehicle use never holds the clock-in: what cannot be sent is left out (#1122).
		const vehicle = vehicleUse.clockIn;
		const result = await clockIn({
			workLocationType: uiState.workLocationType,
			browserTimezone,
			...(vehicle.ok && vehicle.vehicleUse ? { vehicleUse: vehicle.vehicleUse } : {}),
		});

		if (result.success) {
			if (typeof window !== "undefined") {
				localStorage.setItem("z8-work-location-type", uiState.workLocationType);
			}
			warnVehicleUseLeftOut(vehicle, t, result);
			vehicleUse.reset();

			// Saved on this device, not confirmed on the server
			if (!showSavedClockToast(result, "clock_in", t)) {
				toast.success(t("timeTracking.clockInSuccess", "Clocked in successfully"));
			}
			setOpen(false);
		} else if (!showAppendReviewRequiredToast(result, t)) {
			const holidayName = "holidayName" in result ? result.holidayName : undefined;
			const errorMessage = holidayName
				? t("timeTracking.errors.holidayBlockedClockIn", "Cannot clock in on {holidayName}", {
						holidayName,
					})
				: result.error || t("timeTracking.errors.clockInFailed", "Failed to clock in");

			toastClockCommandError(result, errorMessage, {
				description: holidayName
					? t(
							"timeTracking.errors.holidayBlockedDesc",
							"This day is marked as a holiday and time entries are not allowed",
						)
					: undefined,
			});
		}
	};

	const submitClockOut = async (browserTimezone: string | null) => {
		// Untouched or left on the running work's task, the clock-out names no task and
		// the server keeps it while the project stays; any other choice is explicit.
		const taskId =
			uiState.selectedTaskId === undefined
				? undefined
				: taskIdToSend({
						projectId: uiState.selectedProjectId,
						taskId: uiState.selectedTaskId,
						current: {
							projectId: currentTask?.projectId,
							taskId: currentTask?.id,
						},
					});
		const vehicle = vehicleUse.clockOut;
		const result = await clockOut({
			browserTimezone,
			projectId: uiState.selectedProjectId,
			workCategoryId: uiState.selectedWorkCategoryId,
			// The legacy review queue carries no task (#874), so it shows no task picker.
			...(captureMode !== "local-review" ? namedTaskId(taskId) : {}),
			...(uiState.billable === undefined ? {} : { billable: uiState.billable }),
			...(vehicle.ok && vehicle.vehicleUse ? { vehicleUse: vehicle.vehicleUse } : {}),
		});

		if (result.success) {
			warnVehicleUseLeftOut(vehicle, t, result);
			vehicleUse.reset();
			// Saved on this device, not confirmed on the server
			if (showSavedClockToast(result, "clock_out", t)) {
				dispatch({ type: "resetClockOutSelections" });
				setOpen(false);
				return;
			}

			toast.success(t("timeTracking.clockOutSuccess", "Clocked out successfully"));
			if ("data" in result && result.data) showClockOutWarnings(result.data, t);
			// Reset selections after successful clock out
			dispatch({ type: "resetClockOutSelections" });
			// Show notes input and store the entry ID for patching (only for non-queued)
			if ("data" in result && result.data?.id) {
				dispatch({ type: "openNotesInput", entryId: result.data.id });
			} else {
				setOpen(false);
			}
		} else {
			const holidayName = "holidayName" in result ? result.holidayName : undefined;
			// A refused task names its stable reason (#873), worded here.
			const taskRefusal = projectTaskRefusalMessage(
				"code" in result && typeof result.code === "string" ? result.code : null,
			);
			const taskMessage = taskRefusal ? t(taskRefusal[0], taskRefusal[1]) : null;
			const errorMessage = holidayName
				? t("timeTracking.errors.holidayBlocked", "Cannot clock out on {holidayName}", {
						holidayName,
					})
				: taskMessage ||
					result.error ||
					t("timeTracking.errors.clockOutFailed", "Failed to clock out");

			toastClockCommandError(result, errorMessage, {
				description: holidayName
					? t(
							"timeTracking.errors.holidayBlockedDesc",
							"This day is marked as a holiday and time entries are not allowed",
						)
					: undefined,
			});
		}
	};

	const handleClockIn = () => timezoneConfirmation.confirm(submitClockIn);
	const handleClockOut = () => timezoneConfirmation.confirm(submitClockOut);

	const handleSaveNotes = async () => {
		if (!uiState.lastClockOutEntryId || !uiState.notesText.trim()) {
			dispatch({ type: "closeNotesInput" });
			setOpen(false);
			return;
		}

		const result = await updateNotes({
			entryId: uiState.lastClockOutEntryId,
			notes: uiState.notesText.trim(),
		});

		if (result.success) {
			toast.success(t("timeTracking.notesSaved", "Notes saved"));
		} else {
			toast.error(result.error || t("timeTracking.errors.notesSaveFailed", "Failed to save notes"));
		}

		dispatch({ type: "closeNotesInput" });
		setOpen(false);
	};

	const handleDismissNotes = () => {
		dispatch({ type: "closeNotesInput" });
		setOpen(false);
	};

	// Don't render if still loading initial state
	return {
		isLoading,
		isPending,
		isError,
		isFetching,
		refetchStatus,
		t,
		hasEmployee,
		open,
		setOpen,
		setChoicesIntent,
		choicesIntent,
		isClockedIn,
		elapsedSeconds,
		uiState,
		isUpdatingNotes,
		handleDismissNotes,
		dispatch,
		handleSaveNotes,
		captureMode,
		connectionRequired,
		handleClockIn,
		handleClockOut,
		activeWorkPeriod,
		employeeId,
		isClockingOut,
		isMutating: isMutating || timezoneConfirmation.pending,
		timezonePrompt: timezoneConfirmation.prompt,
		assignedProjects,
		shownTaskId,
		currentTask,
		timeFormatter,
		availableWorkCategories,
		handleAddBreak,
		isAddingBreak,
		vehicleUse,
		clockOutNeedsTask,
		handleStartBreak,
		handleResumeBreak,
		isStartingBreak,
		isResumingBreak,
		isOffline,
		isOnBreak,
	};
}

type TimeClockPopoverController = ReturnType<typeof useTimeClockPopoverController>;

function TimeClockLoadingButton({ t }: { t: Translate }) {
	return (
		<Button
			aria-label={t("timeTracking.clockStatus.loading", "Loading clock status")}
			aria-busy="true"
			data-clock-status="pending"
			size="sm"
			disabled
		>
			<IconLoader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
			<span className="hidden sm:inline">
				{t("timeTracking.clockStatus.loading", "Loading clock status")}
			</span>
		</Button>
	);
}

function TimeClockTriggerContent({
	elapsedSeconds,
	isClockedIn,
	isOnBreak,
	label,
}: {
	elapsedSeconds: number;
	isClockedIn: boolean;
	isOnBreak: boolean;
	label: string;
}) {
	// The clock's state as a player: stopped, playing, or paused for a break (#888).
	const Icon = isOnBreak ? IconPlayerPause : isClockedIn ? IconPlayerStop : IconPlayerPlay;
	return (
		<>
			<Icon aria-hidden="true" className="size-4" />
			<span className="hidden sm:inline">{label}</span>
			{isClockedIn && (
				<span className="hidden md:inline text-xs tabular-nums opacity-80">
					{formatDurationWithSeconds(elapsedSeconds)}
				</span>
			)}
		</>
	);
}

function TimeClockPopoverPanel({
	controller,
	timeFormat,
}: {
	controller: TimeClockPopoverController;
	timeFormat: TimeFormat;
}) {
	const {
		t,
		isClockedIn,
		elapsedSeconds,
		uiState,
		isUpdatingNotes,
		handleDismissNotes,
		dispatch,
		handleSaveNotes,
		captureMode,
		connectionRequired,
		handleClockIn,
		handleClockOut,
		activeWorkPeriod,
		employeeId,
		isClockingOut,
		isMutating,
		assignedProjects,
		shownTaskId,
		currentTask,
		timeFormatter,
		availableWorkCategories,
		vehicleUse,
		clockOutNeedsTask,
		handleStartBreak,
		handleResumeBreak,
		isStartingBreak,
		isResumingBreak,
		isOffline,
	} = controller;

	if (uiState.showNotesInput) {
		return (
			<ClockOutNotesView
				isUpdatingNotes={isUpdatingNotes}
				notesText={uiState.notesText}
				onDismiss={handleDismissNotes}
				onNotesChange={(value) => dispatch({ type: "setNotesText", value })}
				onSave={handleSaveNotes}
				t={t}
			/>
		);
	}

	return (
		<ClockControlsView
			captureMode={captureMode}
			connectionRequired={connectionRequired}
			onClockIn={handleClockIn}
			onClockOut={handleClockOut}
			activeStartTime={activeWorkPeriod?.startTime ?? null}
			breakInProgress={
				isClockedIn && activeWorkPeriod?.breakStartedAt
					? {
							since: activeWorkPeriod.breakStartedAt,
							zone: activeWorkPeriod.breakStartedZone ?? null,
						}
					: null
			}
			timeFormat={timeFormat}
			elapsedSeconds={elapsedSeconds}
			employeeId={employeeId}
			isClockedIn={isClockedIn}
			isClockingOut={isClockingOut}
			isMutating={isMutating}
			onClockAction={isClockedIn ? handleClockOut : handleClockIn}
			onProjectChange={(value) => dispatch({ type: "setSelectedProjectId", value })}
			billable={uiState.billable}
			onBillableChange={(value) => dispatch({ type: "setBillable", value })}
			onTaskChange={(value) => dispatch({ type: "setSelectedTaskId", value: value ?? null })}
			onWorkCategoryChange={(value) => dispatch({ type: "setSelectedWorkCategoryId", value })}
			onWorkLocationChange={(value) => dispatch({ type: "setWorkLocationType", value })}
			projects={assignedProjects.projects}
			projectsIsError={assignedProjects.isError}
			projectsIsLoading={assignedProjects.isLoading}
			onProjectsRetry={() => void assignedProjects.refetch()}
			selectedProjectId={uiState.selectedProjectId}
			selectedTaskId={shownTaskId}
			currentTask={currentTask}
			selectedWorkCategoryId={uiState.selectedWorkCategoryId}
			t={t}
			timeFormatter={timeFormatter}
			workCategories={availableWorkCategories.categories}
			workCategoriesIsError={availableWorkCategories.isError}
			workCategoriesIsLoading={availableWorkCategories.isLoading}
			onWorkCategoriesRetry={() => void availableWorkCategories.refetch()}
			workLocationType={uiState.workLocationType}
			vehicleUse={vehicleUse}
			clockOutNeedsTask={clockOutNeedsTask}
			onStartBreak={() => void handleStartBreak()}
			onResumeBreak={() => void handleResumeBreak()}
			isStartingBreak={isStartingBreak}
			isResumingBreak={isResumingBreak}
			isOffline={isOffline}
		/>
	);
}

const subscribeToHydration = () => () => {};
const getHydratedSnapshot = () => true;
const getServerHydrationSnapshot = () => false;

export function TimeClockPopover({ timeFormat = "24h" }: { timeFormat?: TimeFormat }) {
	const hasHydrated = useSyncExternalStore(
		subscribeToHydration,
		getHydratedSnapshot,
		getServerHydrationSnapshot,
	);
	const controller = useTimeClockPopoverController({ timeFormat });
	const {
		isLoading,
		isPending,
		isError,
		isFetching,
		refetchStatus,
		t,
		hasEmployee,
		open,
		setOpen,
		setChoicesIntent,
		choicesIntent,
		isClockedIn,
		elapsedSeconds,
		isMutating,
		handleAddBreak,
		isAddingBreak,
		vehicleUse,
		isOnBreak,
		handleStartBreak,
		isStartingBreak,
		isOffline,
	} = controller;
	if (!hasHydrated) return <TimeClockLoadingButton t={t} />;
	if (isError) {
		return (
			<div role="alert" className="flex items-center gap-2" data-clock-status="unavailable">
				<span className="sr-only text-sm text-muted-foreground sm:not-sr-only">
					{t("timeTracking.clockStatus.unavailable", "Clock status unavailable")}
				</span>
				<Button
					size="icon"
					className="size-8"
					variant="outline"
					aria-label={t("timeTracking.clockStatus.retry", "Retry clock status")}
					title={t("timeTracking.clockStatus.unavailable", "Clock status unavailable")}
					aria-busy={isFetching}
					disabled={isFetching}
					onClick={() => void refetchStatus()}
				>
					<IconRefresh aria-hidden="true" className="size-4" />
				</Button>
			</div>
		);
	}
	if (isLoading || isPending) {
		return <TimeClockLoadingButton t={t} />;
	}

	// Don't render if user doesn't have an employee profile
	if (!hasEmployee) {
		return null;
	}

	const triggerLabel = isOnBreak
		? t("timeTracking.breakInProgress.trigger", "On break")
		: isClockedIn
			? t("header.clock-out", "Clock Out")
			: t("header.clock-in", "Clock In");

	return (
		<div
			className="flex items-center gap-2"
			data-clock-status="ready"
			data-clock-choices={open ? "open" : choicesIntent ? "intent" : "deferred"}
		>
			{controller.timezonePrompt}
			<Popover
				open={open}
				onOpenChange={(nextOpen) => {
					// The confirmation portal must not dismiss the booking/notes disclosure.
					if (!nextOpen && controller.timezonePrompt) return;
					setOpen(nextOpen);
					setChoicesIntent(false);
				}}
			>
				<PopoverTrigger asChild>
					<Button
						aria-label={triggerLabel}
						onPointerEnter={() => controller.setChoicesIntent(true)}
						onPointerLeave={() => controller.setChoicesIntent(false)}
						onFocus={() => controller.setChoicesIntent(true)}
						onBlur={() => controller.setChoicesIntent(false)}
						size="sm"
						variant={isClockedIn ? "destructive" : "default"}
						className={isClockedIn ? "rounded-r-none" : undefined}
					>
						<TimeClockTriggerContent
							elapsedSeconds={elapsedSeconds}
							isClockedIn={isClockedIn}
							isOnBreak={isOnBreak}
							label={triggerLabel}
						/>
					</Button>
				</PopoverTrigger>
				<PopoverContent className="w-72" align="end">
					<div className="@container/widget flex flex-col gap-3">
						<TimeClockPopoverPanel controller={controller} timeFormat={timeFormat} />
					</div>
				</PopoverContent>
			</Popover>
			{/* No other break runs while a break is in progress (#861). */}
			{isClockedIn && !isOnBreak ? (
				<>
					<HeaderStartBreakButton
						onClick={() => void handleStartBreak()}
						disabled={isMutating}
						pending={isStartingBreak}
						isOffline={isOffline}
						className="-ml-2"
						t={t}
					/>
					<QuickBreakPopover
						onAddBreak={handleAddBreak}
						isAddingBreak={isAddingBreak}
						isDisabled={isMutating}
						t={t}
						buttonClassName="-ml-2 h-8 rounded-l-none border-l-0 px-2.5"
						iconOnly
					>
						<BreakVehicleReading state={vehicleUse} disabled={isAddingBreak} t={t} />
					</QuickBreakPopover>
				</>
			) : null}
		</div>
	);
}

function ClockActionButtons({
	captureMode,
	onClockIn,
	onClockOut,
	isMutating,
	isClockedIn,
	onClockAction,
	isClockingOut,
	clockOutNeedsTask,
	breakInProgress,
	onStartBreak,
	onResumeBreak,
	isStartingBreak,
	isResumingBreak,
	isOffline,
	t,
}: Pick<
	Parameters<typeof ClockControlsView>[0],
	| "captureMode"
	| "onClockIn"
	| "onClockOut"
	| "isMutating"
	| "isClockedIn"
	| "onClockAction"
	| "isClockingOut"
	| "clockOutNeedsTask"
	| "breakInProgress"
	| "onStartBreak"
	| "onResumeBreak"
	| "isStartingBreak"
	| "isResumingBreak"
	| "isOffline"
	| "t"
>) {
	return (
		<ClockCaptureControls
			mode={captureMode}
			onClockIn={onClockIn}
			onClockOut={onClockOut}
			disabled={isMutating}
		>
			{/* Resume, or end the day at the break's start (#888). */}
			{breakInProgress ? (
				<OnBreakActions
					onResume={onResumeBreak}
					onEndDay={onClockOut}
					disabled={isMutating}
					resumeDisabled={isOffline}
					endDayDisabled={clockOutNeedsTask}
					isResuming={isResumingBreak}
					isEndingDay={isClockingOut}
					t={t}
				/>
			) : (
				<ClockAndBreakButtons
					isMutating={isMutating}
					isClockedIn={isClockedIn}
					onClockAction={onClockAction}
					isClockingOut={isClockingOut}
					clockOutNeedsTask={clockOutNeedsTask}
					onStartBreak={onStartBreak}
					isStartingBreak={isStartingBreak}
					isResumingBreak={isResumingBreak}
					isOffline={isOffline}
					t={t}
				/>
			)}
		</ClockCaptureControls>
	);
}

/** Clock In or Clock Out, and Start Break while working. */
function ClockAndBreakButtons({
	isMutating,
	isClockedIn,
	onClockAction,
	isClockingOut,
	clockOutNeedsTask,
	onStartBreak,
	isStartingBreak,
	isResumingBreak,
	isOffline,
	t,
}: Pick<
	Parameters<typeof ClockControlsView>[0],
	| "isMutating"
	| "isClockedIn"
	| "onClockAction"
	| "isClockingOut"
	| "clockOutNeedsTask"
	| "onStartBreak"
	| "isStartingBreak"
	| "isResumingBreak"
	| "isOffline"
	| "t"
>) {
	// The clock button's own progress; a break command shows its own.
	const isClocking = isMutating && !isStartingBreak && !isResumingBreak;
	return (
		<div className="flex flex-col gap-2">
			<Button
				size="default"
				variant={isClockedIn ? "destructive" : "default"}
				onClick={onClockAction}
				disabled={isMutating || clockOutNeedsTask}
				className="w-full"
			>
				<ClockButtonLabel
					isClocking={isClocking}
					isClockingOut={isClockingOut}
					isClockedIn={isClockedIn}
					t={t}
				/>
			</Button>
			{isClockedIn ? (
				<StartBreakButton
					onClick={onStartBreak}
					disabled={isMutating || isOffline}
					pending={isStartingBreak}
					t={t}
				/>
			) : null}
		</div>
	);
}

function ClockButtonLabel({
	isClocking,
	isClockingOut,
	isClockedIn,
	t,
}: {
	isClocking: boolean;
	isClockingOut: boolean;
	isClockedIn: boolean;
	t: Translate;
}) {
	if (isClocking) {
		return (
			<>
				<IconLoader2 className="size-4 animate-spin" />
				{isClockingOut
					? t("timeTracking.clockingOut", "Clocking Out…")
					: t("timeTracking.clockingIn", "Clocking In…")}
			</>
		);
	}
	if (isClockedIn) {
		return (
			<>
				<IconPlayerStop aria-hidden="true" className="size-4" />
				{t("timeTracking.clockOut", "Clock Out")}
			</>
		);
	}
	return (
		<>
			<IconPlayerPlay aria-hidden="true" className="size-4" />
			{t("timeTracking.clockIn", "Clock In")}
		</>
	);
}
