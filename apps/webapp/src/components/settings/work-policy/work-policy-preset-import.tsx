"use client";
/* eslint-disable react-doctor/no-giant-component */

import {
	IconArchive,
	IconCopy,
	IconEdit,
	IconFilePlus,
	IconLoader2,
	IconPlus,
	IconRefresh,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { useReducer } from "react";
import { toast } from "sonner";
import {
	archiveWorkPolicyPreset,
	getWorkPolicyPresets,
	type WorkPolicyPresetWithSource,
} from "@/app/[locale]/(app)/settings/work-policies/actions";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { actionErrorMessage } from "@/lib/organization-action/action-error-message";
import { queryKeys } from "@/lib/query";
import { WorkPolicyPresetReviewDialog } from "./work-policy-preset-review-dialog";
import {
	filterWorkPolicyPresets,
	getPresetSource,
	type PresetSourceFilter,
	parsePresetBreakRules,
	summarizeMinutes,
} from "./work-policy-preset-utils";

interface WorkPolicyPresetImportProps {
	organizationId: string;
	onImportSuccess: () => void;
}

type ReviewMode = "createCustom" | "editCustom" | "copySystem" | "useAsPolicy";

interface PresetImportUiState {
	search: string;
	sourceFilter: PresetSourceFilter;
	countryFilter: string;
	reviewOpen: boolean;
	reviewMode: ReviewMode;
	reviewPreset: WorkPolicyPresetWithSource | null;
	archivePreset: WorkPolicyPresetWithSource | null;
}

type PresetImportUiAction =
	| { type: "setSearch"; value: string }
	| { type: "setSourceFilter"; value: PresetSourceFilter }
	| { type: "setCountryFilter"; value: string }
	| {
			type: "openReview";
			mode: ReviewMode;
			preset: WorkPolicyPresetWithSource | null;
	  }
	| { type: "setReviewOpen"; value: boolean }
	| { type: "setArchivePreset"; value: WorkPolicyPresetWithSource | null };

const presetImportInitialState: PresetImportUiState = {
	search: "",
	sourceFilter: "all",
	countryFilter: "all",
	reviewOpen: false,
	reviewMode: "createCustom",
	reviewPreset: null,
	archivePreset: null,
};

function presetImportUiReducer(
	state: PresetImportUiState,
	action: PresetImportUiAction,
): PresetImportUiState {
	switch (action.type) {
		case "setSearch":
			return { ...state, search: action.value };
		case "setSourceFilter":
			return { ...state, sourceFilter: action.value };
		case "setCountryFilter":
			return { ...state, countryFilter: action.value };
		case "openReview":
			return {
				...state,
				reviewMode: action.mode,
				reviewPreset: action.preset,
				reviewOpen: true,
			};
		case "setReviewOpen":
			return { ...state, reviewOpen: action.value };
		case "setArchivePreset":
			return { ...state, archivePreset: action.value };
		default:
			return state;
	}
}

const countryFlags: Record<string, string> = {
	DE: "🇩🇪",
	EU: "🇪🇺",
	FR: "🇫🇷",
	GB: "🇬🇧",
	CH: "🇨🇭",
	AT: "🇦🇹",
	US: "🇺🇸",
	INT: "🌍",
};

function getCountryLabel(
	countryCode: string | null | undefined,
	t: ReturnType<typeof useTranslate>["t"],
): string {
	if (!countryCode)
		return t("settings.workPolicies.presets.international", "International");
	return `${countryFlags[countryCode] ?? countryFlags.INT} ${countryCode}`;
}

function getPresetSummary(
	preset: WorkPolicyPresetWithSource,
	t: ReturnType<typeof useTranslate>["t"],
): string[] {
	const cycles = {
		daily: t("settings.workSchedules.daily", "Daily"),
		weekly: t("settings.workSchedules.weekly", "Weekly"),
		biweekly: t("settings.workSchedules.biweekly", "Biweekly"),
		monthly: t("settings.workSchedules.monthly", "Monthly"),
		yearly: t("settings.workSchedules.yearly", "Yearly"),
	};
	const rules = parsePresetBreakRules(preset.breakRulesJson);
	return [
		t("settings.workPolicies.presets.cycleSummary", "Cycle {cycle}", {
			cycle: preset.scheduleCycle ? cycles[preset.scheduleCycle] : "-",
		}),
		t("settings.workPolicies.presets.hoursSummary", "Hours {hours}", {
			hours: preset.hoursPerCycle ?? "-",
		}),
		t("settings.workPolicies.presets.dailySummary", "Daily {duration}", {
			duration: summarizeMinutes(preset.maxDailyMinutes),
		}),
		t(
			"settings.workPolicies.presets.companyWeeklySummary",
			"Company weekly limit {duration}",
			{ duration: summarizeMinutes(preset.maxWeeklyMinutes) },
		),
		t(
			"settings.workPolicies.presets.uninterruptedSummary",
			"Uninterrupted {duration}",
			{ duration: summarizeMinutes(preset.maxUninterruptedMinutes) },
		),
		rules.length
			? rules
					.map((rule) =>
						t(
							"settings.workPolicies.presets.breakSummary",
							"{breakDuration} after {workDuration}",
							{
								breakDuration: summarizeMinutes(rule.requiredBreakMinutes),
								workDuration: summarizeMinutes(rule.workingMinutesThreshold),
							},
						),
					)
					.join(", ")
			: t("settings.workPolicies.presets.noBreakRules", "No break rules"),
	];
}

export function WorkPolicyPresetImport({
	organizationId,
	onImportSuccess,
}: WorkPolicyPresetImportProps) {
	const { t } = useTranslate();
	const queryClient = useQueryClient();
	const [uiState, dispatch] = useReducer(
		presetImportUiReducer,
		presetImportInitialState,
	);

	const presetsQueryKey = queryKeys.workPolicies.presets(organizationId);

	const {
		data: presets,
		isLoading,
		error,
		refetch,
		isRefetching,
	} = useQuery({
		queryKey: presetsQueryKey,
		queryFn: async () => {
			const result = await getWorkPolicyPresets();
			if (!result.success) {
				throw new Error(
					actionErrorMessage(t, result, {}, [
						"settings.workPolicies.presets.failedToFetchPresets",
						"Failed to fetch presets",
					]),
				);
			}
			return result.data;
		},
		staleTime: 5 * 60 * 1000,
		refetchOnWindowFocus: false,
	});

	const archiveMutation = useMutation({
		mutationFn: (presetId: string) =>
			archiveWorkPolicyPreset(presetId),
		onSuccess: (result) => {
			if (!result.success) {
				toast.error(
					actionErrorMessage(t, result, {}, [
						"settings.workPolicies.archivePresetError",
						"Failed to archive preset",
					]),
				);
				return;
			}

			toast.success(
				t("settings.workPolicies.archivePresetSuccess", "Preset archived"),
			);
			queryClient.invalidateQueries({ queryKey: presetsQueryKey });
			dispatch({ type: "setArchivePreset", value: null });
			onImportSuccess();
		},
		onError: () => {
			toast.error(
				t(
					"settings.workPolicies.archivePresetError",
					"Failed to archive preset",
				),
			);
		},
	});

	const openReviewDialog = (
		mode: ReviewMode,
		preset: WorkPolicyPresetWithSource | null = null,
	) => {
		dispatch({ type: "openReview", mode, preset });
	};

	const handleReviewSuccess = () => {
		queryClient.invalidateQueries({ queryKey: presetsQueryKey });
		queryClient.invalidateQueries({
			queryKey: queryKeys.workPolicies.list(organizationId),
		});
		queryClient.invalidateQueries({
			queryKey: queryKeys.workPolicies.assignments(organizationId),
		});
		onImportSuccess();
	};

	const countries = Array.from(
		new Set(
			(presets ?? [])
				.map((preset) => preset.countryCode)
				.filter((code): code is string => Boolean(code)),
		),
	).sort();
	const filteredPresets = filterWorkPolicyPresets(presets ?? [], {
		search: uiState.search,
		source: uiState.sourceFilter,
		countryCode: uiState.countryFilter === "all" ? null : uiState.countryFilter,
	});

	if (isLoading) {
		return (
			<div
				className="card-grid [--card-grid-min:24rem]"
				aria-busy="true"
				data-testid="work-policy-presets-loading"
			>
				{[1, 2, 3].map((i) => (
					<Card key={i}>
						<CardHeader>
							<Skeleton className="h-6 w-40" aria-hidden="true" />
							<Skeleton className="h-4 w-full" aria-hidden="true" />
						</CardHeader>
						<CardContent>
							<Skeleton className="h-28 w-full" aria-hidden="true" />
						</CardContent>
					</Card>
				))}
			</div>
		);
	}

	if (error) {
		return (
			<Card>
				<CardContent className="py-8 text-center">
					<p role="alert" className="text-destructive">
						{t(
							"settings.workPolicies.presetsLoadError",
							"Failed to load presets",
						)}
					</p>
					<Button
						className="mt-4"
						variant="outline"
						onClick={() => void refetch()}
						disabled={isRefetching}
					>
						{isRefetching ? (
							<IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
						) : (
							<IconRefresh className="mr-2 size-4" aria-hidden="true" />
						)}
						{t("common.retry", "Retry")}
					</Button>
				</CardContent>
			</Card>
		);
	}

	return (
		<div className="space-y-4">
			<div className="flex flex-col gap-3 rounded-lg border bg-card p-4 @2xl/main:flex-row @2xl/main:items-center @2xl/main:justify-between">
				<div>
					<h2 className="font-semibold text-base">
						{t("settings.workPolicies.presetLibrary", "Preset library")}
					</h2>
					<p className="text-muted-foreground text-sm">
						{t(
							"settings.workPolicies.presetLibraryDescription",
							"Start from system templates or maintain reusable custom presets.",
						)}
					</p>
				</div>
				<Button onClick={() => openReviewDialog("createCustom")}>
					<IconPlus className="mr-2 size-4" aria-hidden="true" />
					{t(
						"settings.workPolicies.createCustomPreset",
						"Create custom preset",
					)}
				</Button>
			</div>

			<div className="grid gap-3 @2xl/main:grid-cols-[minmax(0,28rem)_auto_auto] @2xl/main:justify-start">
				<Input
					aria-label={t(
						"settings.workPolicies.searchPresets",
						"Search presets",
					)}
					autoComplete="off"
					name="preset-search"
					value={uiState.search}
					onChange={(event) =>
						dispatch({ type: "setSearch", value: event.target.value })
					}
					placeholder={t(
						"settings.workPolicies.presets.searchPresets",
						"Search presets...",
					)}
				/>
				<Select
					value={uiState.sourceFilter}
					onValueChange={(value) =>
						dispatch({
							type: "setSourceFilter",
							value: value as PresetSourceFilter,
						})
					}
				>
					<SelectTrigger
						className="w-full @2xl/main:w-36"
						aria-label={t(
							"settings.workPolicies.presets.presetSource",
							"Preset source",
						)}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">
							{t("settings.workPolicies.allSources", "All sources")}
						</SelectItem>
						<SelectItem value="system">
							{t("settings.workPolicies.systemSource", "System")}
						</SelectItem>
						<SelectItem value="custom">
							{t("settings.workPolicies.customSource", "Custom")}
						</SelectItem>
					</SelectContent>
				</Select>
				<Select
					value={uiState.countryFilter}
					onValueChange={(value) =>
						dispatch({ type: "setCountryFilter", value })
					}
				>
					<SelectTrigger
						className="w-full @2xl/main:w-36"
						aria-label={t(
							"settings.workPolicies.presets.presetCountry",
							"Preset country",
						)}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="all">
							{t("settings.workPolicies.allCountries", "All countries")}
						</SelectItem>
						{countries.map((countryCode) => (
							<SelectItem key={countryCode} value={countryCode}>
								{getCountryLabel(countryCode, t)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			{!presets || presets.length === 0 ? (
				<Card>
					<CardContent className="py-12 text-center">
						<div className="flex flex-col items-center gap-4">
							<div className="rounded-full bg-muted p-4">
								<IconFilePlus className="size-8 text-muted-foreground" aria-hidden="true" />
							</div>
							<div>
								<h3 className="font-medium text-lg">
									{t("settings.workPolicies.noPresets", "No presets available")}
								</h3>
								<p className="mt-1 text-muted-foreground text-sm">
									{t(
										"settings.workPolicies.noPresetsDescription",
										"Create a custom preset to reuse policy defaults across your organization.",
									)}
								</p>
							</div>
						</div>
					</CardContent>
				</Card>
			) : filteredPresets.length === 0 ? (
				<Card>
					<CardContent className="py-8 text-center text-muted-foreground text-sm">
						{t(
							"settings.workPolicies.noMatchingPresets",
							"No presets match your filters",
						)}
					</CardContent>
				</Card>
			) : (
				<div className="card-grid [--card-grid-min:24rem]">
					{filteredPresets.map((preset) => {
						const source = getPresetSource(preset);
						const isArchiving =
							archiveMutation.variables === preset.id &&
							archiveMutation.isPending;
						// Card actions repeat across cards; the title tells them apart for assistive tech.
						const titleId = `work-policy-preset-${preset.id}-title`;

						return (
							<Card key={preset.id} className="flex flex-col">
								<CardHeader className="pb-3">
									<div className="flex items-start justify-between gap-3">
										<div className="min-w-0 space-y-2">
											<CardTitle as="h3" id={titleId} className="text-base leading-tight">
												{preset.name}
											</CardTitle>
											<div className="flex flex-wrap gap-2">
												<Badge
													variant={
														source === "system" ? "secondary" : "outline"
													}
												>
													{source === "system"
														? t("settings.workPolicies.systemPreset", "System")
														: t("settings.workPolicies.customPreset", "Custom")}
												</Badge>
												<Badge variant="outline">
													{getCountryLabel(preset.countryCode, t)}
												</Badge>
											</div>
										</div>
									</div>
									{preset.description ? (
										<CardDescription className="line-clamp-2">
											{preset.description}
										</CardDescription>
									) : null}
								</CardHeader>
								<CardContent className="flex flex-1 flex-col justify-between gap-4">
									<div className="grid gap-2 text-sm">
										{getPresetSummary(preset, t).map((summary) => (
											<div
												key={summary}
												className="rounded-md bg-muted/50 px-3 py-2 text-muted-foreground tabular-nums"
											>
												{summary}
											</div>
										))}
									</div>

									<div className="grid grid-cols-1 gap-2">
										<Button
											size="sm"
											aria-describedby={titleId}
											onClick={() => openReviewDialog("useAsPolicy", preset)}
										>
											<IconFilePlus className="mr-2 size-4" aria-hidden="true" />
											{t("settings.workPolicies.useAsPolicy", "Use as policy")}
										</Button>
										{source === "system" ? (
											<Button
												variant="outline"
												size="sm"
												className="h-auto min-h-8 whitespace-normal"
												aria-describedby={titleId}
												onClick={() => openReviewDialog("copySystem", preset)}
											>
												<IconCopy className="mr-2 size-4" aria-hidden="true" />
												{t(
													"settings.workPolicies.copyToCustomPreset",
													"Copy to custom preset",
												)}
											</Button>
										) : (
											<div className="flex flex-wrap gap-2 *:flex-1">
												<Button
													variant="outline"
													size="sm"
													aria-describedby={titleId}
													onClick={() => openReviewDialog("editCustom", preset)}
												>
													<IconEdit className="mr-2 size-4" aria-hidden="true" />
													{t("settings.workPolicies.editPreset", "Edit preset")}
												</Button>
												<Button
													variant="outline"
													size="sm"
													aria-describedby={titleId}
													disabled={archiveMutation.isPending}
													onClick={() =>
														dispatch({
															type: "setArchivePreset",
															value: preset,
														})
													}
												>
													{isArchiving ? (
														<IconLoader2
															className="mr-2 size-4 animate-spin"
															aria-hidden="true"
														/>
													) : (
														<IconArchive className="mr-2 size-4" aria-hidden="true" />
													)}
													{t("settings.workPolicies.archivePreset", "Archive")}
												</Button>
											</div>
										)}
									</div>
								</CardContent>
							</Card>
						);
					})}
				</div>
			)}

			<WorkPolicyPresetReviewDialog
				open={uiState.reviewOpen}
				onOpenChange={(open) =>
					dispatch({ type: "setReviewOpen", value: open })
				}
				organizationId={organizationId}
				mode={uiState.reviewMode}
				preset={uiState.reviewPreset}
				onSuccess={handleReviewSuccess}
			/>

			<AlertDialog
				open={uiState.archivePreset !== null}
				onOpenChange={(open) => {
					if (!open && !archiveMutation.isPending) {
						dispatch({ type: "setArchivePreset", value: null });
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{t(
								"settings.workPolicies.archivePresetNamedTitle",
								"Archive the preset “{name}”?",
								{ name: uiState.archivePreset?.name ?? "" },
							)}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{t(
								"settings.workPolicies.archivePresetDescription",
								"This removes the preset from the library. Existing policies created from it are not changed.",
							)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={archiveMutation.isPending}>
							{t("common.cancel", "Cancel")}
						</AlertDialogCancel>
						<AlertDialogAction
							disabled={!uiState.archivePreset || archiveMutation.isPending}
							onClick={(event) => {
								// Stay open until the archive settles; Base UI's Close ignores preventDefault.
								event.preventDefault();
								(
									event as unknown as { preventBaseUIHandler?: () => void }
								).preventBaseUIHandler?.();
								if (archiveMutation.isPending) return;
								if (uiState.archivePreset)
									archiveMutation.mutate(uiState.archivePreset.id);
							}}
						>
							{archiveMutation.isPending ? (
								<IconLoader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
							) : null}
							{t(
								"settings.workPolicies.confirmArchivePreset",
								"Archive preset",
							)}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
