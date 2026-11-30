"use client";

import { IconAlertTriangle } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import { updateTimezone } from "@/app/[locale]/(app)/settings/profile/actions";
import { useUserTimezone } from "@/components/providers/user-preferences-provider";
import { useComplianceStatus } from "@/hooks/use-compliance-status";
import { projectTaskRefusalMessage } from "@/lib/projects/project-task-model";
import { type TimeClockState, useElapsedTimer, useTimeClock } from "@/lib/query";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { getBrowserTimezone } from "@/lib/time-tracking/timezone-capture";
import {
	normalizeWorkLocationType,
	type WorkLocationType,
} from "@/lib/time-tracking/work-location";
import { showAppendReviewRequiredToast } from "./append-review-toast";
import { breakInProgressHandlers } from "./break-in-progress-handlers";
import { toastClockCommandError } from "./clock-command-error-toast";
import { useClockVehicleUse } from "./clock-vehicle-use";
import { warnVehicleUseLeftOut } from "./clock-vehicle-use-notice";
import { showSavedClockToast } from "./saved-clock-toast";
import { useQuickBreakHandler } from "./use-quick-break-handler";
import { workRestrictionWarningMessage } from "./work-restriction-warning";

interface ActiveWorkPeriodData {
	id: string;
	startTime: Date;
	endTime: Date | null;
	breakStartedAt?: Date | null;
	breakStartedZone?: string | null;
}

interface ClockInOutWidgetState {
	workLocationType: WorkLocationType;
	showNotesInput: boolean;
	lastClockOutEntryId: string | null;
	notesText: string;
	exceptionDialogOpen: boolean;
	exceptionType: string;
}

type PendingTimezoneMismatch = {
	browserTimezone: string;
	savedTimezone: string;
	action: "clock_in" | "clock_out";
} | null;

type ClockInOutWidgetAction =
	| { type: "setWorkLocationType"; value: WorkLocationType }
	| { type: "setNotesText"; value: string }
	| { type: "openNotesInput"; entryId: string }
	| { type: "closeNotesInput" }
	| { type: "openExceptionDialog"; exceptionType: string }
	| { type: "setExceptionDialogOpen"; value: boolean };

function getInitialWorkLocationType(): WorkLocationType {
	if (typeof window === "undefined") {
		return "office";
	}

	return normalizeWorkLocationType(localStorage.getItem("z8-work-location-type"));
}

function createInitialWidgetState(): ClockInOutWidgetState {
	return {
		workLocationType: getInitialWorkLocationType(),
		showNotesInput: false,
		lastClockOutEntryId: null,
		notesText: "",
		exceptionDialogOpen: false,
		exceptionType: "rest_period",
	};
}

function clockInOutWidgetReducer(
	state: ClockInOutWidgetState,
	action: ClockInOutWidgetAction,
): ClockInOutWidgetState {
	switch (action.type) {
		case "setWorkLocationType":
			return { ...state, workLocationType: action.value };
		case "setNotesText":
			return { ...state, notesText: action.value };
		case "openNotesInput":
			return {
				...state,
				showNotesInput: true,
				lastClockOutEntryId: action.entryId,
				notesText: "",
			};
		case "closeNotesInput":
			return {
				...state,
				showNotesInput: false,
				lastClockOutEntryId: null,
				notesText: "",
			};
		case "openExceptionDialog":
			return {
				...state,
				exceptionDialogOpen: true,
				exceptionType: action.exceptionType,
			};
		case "setExceptionDialogOpen":
			return { ...state, exceptionDialogOpen: action.value };
	}
}

export function useClockInOutWidget(initialWorkPeriod: ActiveWorkPeriodData | null) {
	const { t } = useTranslate();
	const savedTimezone = useUserTimezone();
	const [uiState, dispatch] = useReducer(
		clockInOutWidgetReducer,
		undefined,
		createInitialWidgetState,
	);
	const [timezoneMismatch, setTimezoneMismatch] = useState<PendingTimezoneMismatch>(null);
	const [isTimezoneContinuationPending, setIsTimezoneContinuationPending] = useState(false);
	const isTimezoneContinuationPendingRef = useRef(false);

	const initialData: TimeClockState = {
		hasEmployee: true,
		employeeId: null,
		isClockedIn: !!initialWorkPeriod,
		activeWorkPeriod: initialWorkPeriod
			? {
					id: initialWorkPeriod.id,
					startTime: initialWorkPeriod.startTime,
					breakStartedAt: initialWorkPeriod.breakStartedAt ?? null,
					breakStartedZone: initialWorkPeriod.breakStartedZone ?? null,
				}
			: null,
	};

	const timeClock = useTimeClock({ initialData });
	const elapsedSeconds = useElapsedTimer(timeClock.activeWorkPeriod?.startTime ?? null);
	const vehicleUse = useClockVehicleUse({ enabled: true });
	const handleAddBreak = useQuickBreakHandler(timeClock.addBreak, t, vehicleUse);
	const { handleStartBreak, handleResumeBreak } = breakInProgressHandlers(timeClock, t);

	useEffect(() => {
		localStorage.setItem("z8-work-location-type", uiState.workLocationType);
	}, [uiState.workLocationType]);

	const compliance = useComplianceStatus({
		currentSessionMinutes: Math.floor(elapsedSeconds / 60),
		isClockedIn: timeClock.isClockedIn,
		enabled: true,
		enablePolling: timeClock.isClockedIn,
		pollingInterval: 60000,
	});

	const handleRequestException = (exceptionType = "rest_period") => {
		dispatch({ type: "openExceptionDialog", exceptionType });
	};

	async function submitClockIn(browserTimezone: string | null) {
		// Vehicle use never holds the clock-in: what cannot be sent is left out (#1122).
		const vehicle = vehicleUse.clockIn;
		const result = await timeClock.clockIn({
			workLocationType: uiState.workLocationType,
			browserTimezone,
			...(vehicle.ok && vehicle.vehicleUse ? { vehicleUse: vehicle.vehicleUse } : {}),
		});
		if (result.success) {
			warnVehicleUseLeftOut(vehicle, t, result);
			vehicleUse.reset();
			if (showSavedClockToast(result, "clock_in", t)) return;

			toast.success(t("timeTracking.clockInSuccess", "Clocked in successfully"));
			return;
		}

		if (showAppendReviewRequiredToast(result, t)) return;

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

	async function submitClockOut(browserTimezone: string | null) {
		const vehicle = vehicleUse.clockOut;
		const result = await timeClock.clockOut({
			browserTimezone,
			...(vehicle.ok && vehicle.vehicleUse ? { vehicleUse: vehicle.vehicleUse } : {}),
		});
		if (result.success) {
			warnVehicleUseLeftOut(vehicle, t, result);
			vehicleUse.reset();
			if (showSavedClockToast(result, "clock_out", t)) return;

			toast.success(t("timeTracking.clockOutSuccess", "Clocked out successfully"));
			if ("data" in result && result.data) {
				for (const warning of result.data.complianceWarnings ?? []) {
					if (warning.type === "work_restriction") {
						// Neutral by design (#2115): never names why the work is restricted.
						toast.warning(t("timeTracking.compliance.violation", "Compliance Violation"), {
							description: workRestrictionWarningMessage(
								warning,
								t,
								document.documentElement.lang || "en",
							),
							duration: 8000,
							icon: <IconAlertTriangle className="size-5 text-orange-500" />,
						});
					} else if (warning.severity === "violation") {
						toast.warning(t("timeTracking.compliance.violation", "Compliance Violation"), {
							description: warning.message,
							duration: 8000,
							icon: <IconAlertTriangle className="size-5 text-orange-500" />,
						});
					} else {
						toast.info(t("timeTracking.compliance.warning", "Compliance Notice"), {
							description: warning.message,
							duration: 6000,
						});
					}
				}

				if (result.data.breakAdjustment) {
					toast.info(
						t("timeTracking.autoAdjusted.toast.title", "Break auto-added for compliance"),
						{
							description: t(
								"timeTracking.autoAdjusted.toast.description",
								"A {breakMinutes}-minute break was added to comply with time regulations.",
								{ breakMinutes: result.data.breakAdjustment.breakMinutes },
							),
							duration: 8000,
						},
					);
				}

				if (result.data.id) {
					dispatch({ type: "openNotesInput", entryId: result.data.id });
				}
			}

			return;
		}

		const holidayName = "holidayName" in result ? result.holidayName : undefined;
		// A refused task names its stable reason (#873, #884), worded like every
		// booking surface words it. The widget has no task picker; the clock has.
		const taskRefusal = projectTaskRefusalMessage(
			"code" in result && typeof result.code === "string" ? result.code : null,
		);
		const errorMessage = holidayName
			? t("timeTracking.errors.holidayBlocked", "Cannot clock out on {holidayName}", {
					holidayName,
				})
			: taskRefusal
				? t(taskRefusal[0], taskRefusal[1])
				: result.error || t("timeTracking.errors.clockOutFailed", "Failed to clock out");

		toastClockCommandError(result, errorMessage, {
			description: holidayName
				? t(
						"timeTracking.errors.holidayBlockedDesc",
						"This day is marked as a holiday and time entries are not allowed",
					)
				: taskRefusal
					? t(
							"timeTracking.errors.chooseTaskInClock",
							"Open the clock at the top of the page, choose a task, then clock out.",
						)
					: undefined,
		});
	}

	const handleClockIn = async () => {
		// Capturing review evidence does not execute a policy-admitted clock-in.
		if (timeClock.isOffline) return submitClockIn(getBrowserTimezone());
		if (compliance.restPeriodEnforcement === "block" && !compliance.canClockIn) {
			const exceptionResult = await compliance.checkException("rest_period");
			if (!exceptionResult.hasException) {
				toast.error(t("timeTracking.errors.restPeriodBlocked", "Rest period not complete"), {
					description: t(
						"timeTracking.errors.restPeriodBlockedDesc",
						"You must complete the required rest period before clocking in. Request an exception if needed.",
					),
				});
				return;
			}
		}

		const browserTimezone = getBrowserTimezone();
		if (browserTimezone && browserTimezone !== savedTimezone) {
			setTimezoneMismatch({
				browserTimezone,
				savedTimezone,
				action: "clock_in",
			});
			return;
		}

		await submitClockIn(browserTimezone);
	};

	const handleClockOut = async () => {
		// A deferred mismatch dialog could resume as a server clock-out once online.
		if (timeClock.isOffline) return submitClockOut(getBrowserTimezone());
		const browserTimezone = getBrowserTimezone();
		if (browserTimezone && browserTimezone !== savedTimezone) {
			setTimezoneMismatch({
				browserTimezone,
				savedTimezone,
				action: "clock_out",
			});
			return;
		}

		await submitClockOut(browserTimezone);
	};

	async function submitTimezoneMismatch(mismatch: NonNullable<PendingTimezoneMismatch>) {
		const { action, browserTimezone } = mismatch;
		if (action === "clock_in") {
			await submitClockIn(browserTimezone);
			return;
		}

		await submitClockOut(browserTimezone);
	}

	async function continueTimezoneMismatch() {
		if (!timezoneMismatch || isTimezoneContinuationPendingRef.current) return;
		isTimezoneContinuationPendingRef.current = true;
		setIsTimezoneContinuationPending(true);

		await runWithCleanup(
			async () => {
				await submitTimezoneMismatch(timezoneMismatch);
				setTimezoneMismatch(null);
			},
			() => {
				isTimezoneContinuationPendingRef.current = false;
				setIsTimezoneContinuationPending(false);
			},
		);
	}

	async function handleTimezoneMismatchUpdateAndContinue() {
		if (!timezoneMismatch || isTimezoneContinuationPendingRef.current) return;
		isTimezoneContinuationPendingRef.current = true;
		setIsTimezoneContinuationPending(true);

		await runWithCleanup(
			async () => {
				try {
					const result = await updateTimezone(timezoneMismatch.browserTimezone);
					if (!result?.success) {
						toast.error(result?.error || "Failed to update timezone");
						return;
					}

					await submitTimezoneMismatch(timezoneMismatch);
					setTimezoneMismatch(null);
				} catch {
					toast.error(
						t("header.timezone.updateError", "An error occurred while updating timezone"),
					);
				}
			},
			() => {
				isTimezoneContinuationPendingRef.current = false;
				setIsTimezoneContinuationPending(false);
			},
		);
	}

	const handleSaveNotes = async () => {
		const trimmedNotes = uiState.notesText.trim();
		if (!uiState.lastClockOutEntryId || !trimmedNotes) {
			dispatch({ type: "closeNotesInput" });
			return;
		}

		const result = await timeClock.updateNotes({
			entryId: uiState.lastClockOutEntryId,
			notes: trimmedNotes,
		});

		if (result.success) {
			toast.success(t("timeTracking.notesSaved", "Notes saved"));
		} else {
			toast.error(result.error || t("timeTracking.errors.notesSaveFailed", "Failed to save notes"));
		}

		dispatch({ type: "closeNotesInput" });
	};

	return {
		t,
		uiState,
		elapsedSeconds,
		...timeClock,
		...compliance,
		timezoneMismatch,
		isTimezoneContinuationPending,
		handleClockIn,
		handleClockOut,
		handleTimezoneMismatchUpdateAndContinue,
		handleTimezoneMismatchContinueOnce: continueTimezoneMismatch,
		handleTimezoneMismatchCancel: () => setTimezoneMismatch(null),
		handleAddBreak,
		handleStartBreak,
		handleResumeBreak,
		vehicleUse,
		handleSaveNotes,
		handleDismissNotes: () => dispatch({ type: "closeNotesInput" }),
		handleRequestException,
		setWorkLocationType: (value: WorkLocationType) =>
			dispatch({ type: "setWorkLocationType", value }),
		setNotesText: (value: string) => dispatch({ type: "setNotesText", value }),
		setExceptionDialogOpen: (value: boolean) => dispatch({ type: "setExceptionDialogOpen", value }),
	};
}
