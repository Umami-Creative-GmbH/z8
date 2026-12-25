"use client";

import {
	IconClockHour4,
	IconLoader2,
	IconPencil,
	IconPlus,
	IconTrash,
	IconX,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { withdrawOwnPersonalDetailsRequest } from "@/app/[locale]/(app)/settings/employees/personal-details-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { actionErrorMessage, type Translate } from "@/lib/organization-action/action-error-message";
import { childDisplayName } from "@/lib/organization/personal-details/child";
import type {
	ChildValue,
	ChildView,
	OwnChildRequest,
	OwnPersonalDetailsRequest,
} from "@/lib/organization/personal-details/types";
import { PART_ACTIONS } from "./action-row";
import { ChildForm } from "./child-form";
import { useFormatDay } from "./history-list";
import { childGenderLabel, PERSONAL_DETAILS_REFUSALS } from "./personal-details-copy";
import { RemoveChildForm } from "./remove-child-form";

/** A child in one line: their name, date of birth and gender. */
function ChildSummary({ child }: { child: ChildValue }) {
	const { t } = useTranslate();
	const formatDay = useFormatDay();
	return (
		<div className="min-w-0 text-sm">
			<p className="break-words font-medium">{childDisplayName(child)}</p>
			<p className="text-muted-foreground">
				{t("settings.personalDetails.children.bornOn", "Born {date}", {
					date: formatDay(child.dateOfBirth),
				})}
				{child.gender ? ` · ${childGenderLabel(t, child.gender)}` : null}
			</p>
		</div>
	);
}

/** The child a request is about: the asked one, or the one to remove as it was recorded. */
function AskedChild({ request }: { request: OwnChildRequest }) {
	const child = request.action === "remove" ? request.child : request.proposed;
	return child ? <ChildSummary child={child} /> : null;
}

function NoChildren() {
	const { t } = useTranslate();
	return (
		<p className="text-sm text-muted-foreground">
			{t("settings.personalDetails.children.none", "No children on file.")}
		</p>
	);
}

/**
 * The employee's children on the employee page (#2109), in full, for a decider:
 * add, correct and remove each one directly. Hidden for an External Contractor.
 */
export function EmployeeChildrenSection({
	employeeId,
	recordedChildren: children,
	today,
	mayChange,
	busy,
	onChanged,
}: {
	employeeId: string;
	recordedChildren: ChildView[];
	/** Today in the organization's timezone, YYYY-MM-DD. */
	today: string;
	mayChange: boolean;
	busy: boolean;
	onChanged: () => void;
}) {
	const { t } = useTranslate();
	const [editing, setEditing] = useState<
		{ mode: "add" } | { mode: "correct" | "remove"; child: ChildView } | null
	>(null);
	const done = () => {
		setEditing(null);
		onChanged();
	};
	return (
		<section className="space-y-4 border-t pt-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-semibold">
					{t("settings.personalDetails.children.title", "Children")}
				</h3>
				{mayChange && editing === null ? (
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => setEditing({ mode: "add" })}
					>
						<IconPlus className="size-4" aria-hidden="true" />
						{t("settings.personalDetails.children.add", "Add child")}
					</Button>
				) : null}
			</div>
			{editing?.mode === "add" ? (
				<ChildForm
					mode="add"
					employeeId={employeeId}
					today={today}
					onSaved={done}
					onCancel={() => setEditing(null)}
				/>
			) : null}
			{children.length === 0 ? (
				<NoChildren />
			) : (
				<ul className="divide-y rounded-lg border" aria-busy={busy}>
					{children.map((child) => (
						<li key={child.id} className="space-y-3 p-3">
							<div className="flex flex-wrap items-start justify-between gap-2">
								<ChildSummary child={child} />
								{mayChange && editing === null ? (
									<div className={PART_ACTIONS}>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											onClick={() => setEditing({ mode: "correct", child })}
										>
											<IconPencil className="size-4" aria-hidden="true" />
											{t("settings.personalDetails.children.correct", "Correct child")}
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											onClick={() => setEditing({ mode: "remove", child })}
										>
											<IconTrash className="size-4" aria-hidden="true" />
											{t("settings.personalDetails.children.remove", "Remove child")}
										</Button>
									</div>
								) : null}
							</div>
							{editing?.mode === "correct" && editing.child.id === child.id ? (
								<ChildForm
									mode="correct"
									employeeId={employeeId}
									child={child}
									today={today}
									onSaved={done}
									onCancel={() => setEditing(null)}
								/>
							) : null}
							{editing?.mode === "remove" && editing.child.id === child.id ? (
								<RemoveChildForm
									mode="remove"
									employeeId={employeeId}
									child={child}
									onSaved={done}
									onCancel={() => setEditing(null)}
								/>
							) : null}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

/** What an open child request asks for, in one line; one static `t()` call per key. */
function openChildRequestTitle(t: Translate, action: OwnChildRequest["action"]): string {
	switch (action) {
		case "add":
			return t(
				"settings.profile.personalDetails.request.openChildAddTitle",
				"Request to add a child, waiting for approval",
			);
		case "correct":
			return t(
				"settings.profile.personalDetails.request.openChildCorrectTitle",
				"Correction requested, waiting for approval",
			);
		case "remove":
			return t(
				"settings.profile.personalDetails.request.openChildRemoveTitle",
				"Removal requested, waiting for approval",
			);
	}
}

function rejectedChildRequestTitle(t: Translate, action: OwnChildRequest["action"]): string {
	switch (action) {
		case "add":
			return t(
				"settings.profile.personalDetails.request.rejectedChildAddTitle",
				"Your request to add a child was rejected",
			);
		case "correct":
			return t(
				"settings.profile.personalDetails.request.rejectedChildCorrectTitle",
				"Your request to correct a child was rejected",
			);
		case "remove":
			return t(
				"settings.profile.personalDetails.request.rejectedChildRemoveTitle",
				"Your request to remove a child was rejected",
			);
	}
}

/**
 * The employee's own children in their settings (#2109), in full and read-only:
 * each with a way to request a correction or removal, or its open request to
 * withdraw, plus any number of open requests to add one. For an External
 * Contractor, who has no children, only open requests show (without values),
 * to withdraw them.
 */
export function OwnChildrenSection({
	recordedChildren: children,
	today,
	requests,
}: {
	/** Null for an External Contractor. */
	recordedChildren: ChildView[] | null;
	/** Today in the organization's timezone, YYYY-MM-DD. */
	today: string;
	/** The employee's requests, latest first; null when they could not be read. */
	requests: OwnPersonalDetailsRequest[] | null;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const [editing, setEditing] = useState<
		{ mode: "requestAdd" } | { mode: "requestCorrect" | "requestRemove"; child: ChildView } | null
	>(null);
	const [withdrawing, startWithdraw] = useTransition();
	const childRequests = (requests ?? []).filter(
		(request): request is OwnPersonalDetailsRequest & OwnChildRequest => request.part === "child",
	);
	const open = childRequests.filter((request) => request.status === "open");
	const openFor = (childId: string) => open.find((request) => request.childId === childId);
	// Additions, and corrections or removals of a child no longer listed (removed since,
	// or hidden for an External Contractor): each shown on its own, to withdraw.
	const unlisted = open.filter(
		(request) =>
			request.action === "add" || !children?.some((child) => child.id === request.childId),
	);
	// A rejection shows until the employee asks again.
	const latest = childRequests[0];
	const rejected = latest?.status === "rejected" ? latest : null;
	const requestable = requests !== null && children !== null;
	if (children === null && open.length === 0) return null;

	const done = () => {
		setEditing(null);
		router.refresh();
	};
	const withdraw = (requestId: string) =>
		startWithdraw(async () => {
			try {
				const result = await withdrawOwnPersonalDetailsRequest({ requestId });
				if (result.success) {
					toast.success(
						t("settings.profile.personalDetails.request.withdrawn", "Request withdrawn."),
					);
				} else {
					toast.error(
						actionErrorMessage(t, result, PERSONAL_DETAILS_REFUSALS, [
							"settings.profile.personalDetails.request.withdrawFailed",
							"Could not withdraw the request. Try again.",
						]),
					);
				}
			} catch {
				toast.error(
					t(
						"settings.profile.personalDetails.request.withdrawFailed",
						"Could not withdraw the request. Try again.",
					),
				);
			}
			router.refresh();
		});

	const openPanel = (request: OwnChildRequest & { id: string; reason: string | null }) => (
		<div
			key={request.id}
			role="group"
			aria-label={openChildRequestTitle(t, request.action)}
			className="space-y-3 rounded-lg border border-dashed p-3"
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex items-center gap-2 text-sm font-medium">
					<IconClockHour4 className="size-4 text-muted-foreground" aria-hidden="true" />
					{openChildRequestTitle(t, request.action)}
				</div>
				<div className={PART_ACTIONS}>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={withdrawing}
						onClick={() => withdraw(request.id)}
					>
						{withdrawing ? (
							<IconLoader2 className="size-4 animate-spin" aria-hidden="true" />
						) : (
							<IconX className="size-4" aria-hidden="true" />
						)}
						{t("settings.profile.personalDetails.request.withdraw", "Withdraw request")}
					</Button>
				</div>
			</div>
			{request.externalContractor ? (
				<p className="text-sm text-muted-foreground">
					{t(
						"settings.profile.personalDetails.request.childExternalContractor",
						"You're now an External Contractor, so this request can't be approved. You can withdraw it.",
					)}
				</p>
			) : (
				<AskedChild request={request} />
			)}
			{request.reason ? (
				<p className="text-sm text-muted-foreground">
					{request.action === "remove"
						? t("settings.profile.personalDetails.request.yourReason", "Your reason: {reason}", {
								reason: request.reason,
							})
						: t("settings.profile.personalDetails.request.yourNote", "Your note: {note}", {
								note: request.reason,
							})}
				</p>
			) : null}
		</div>
	);

	return (
		<section className="space-y-4 border-t pt-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-semibold">
					{t("settings.personalDetails.children.title", "Children")}
				</h3>
				{requestable && editing === null ? (
					<div className={PART_ACTIONS}>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => setEditing({ mode: "requestAdd" })}
						>
							<IconPlus className="size-4" aria-hidden="true" />
							{t("settings.profile.personalDetails.request.childAdd", "Request to add a child")}
						</Button>
					</div>
				) : null}
			</div>
			{rejected ? (
				<Alert>
					<AlertTitle>{rejectedChildRequestTitle(t, rejected.action)}</AlertTitle>
					<AlertDescription>{rejected.decisionReason}</AlertDescription>
				</Alert>
			) : null}
			{editing?.mode === "requestAdd" ? (
				<ChildForm
					mode="requestAdd"
					today={today}
					onSaved={done}
					onCancel={() => setEditing(null)}
				/>
			) : null}
			{unlisted.map(openPanel)}
			{children === null ? null : children.length === 0 ? (
				<NoChildren />
			) : (
				<ul className="divide-y rounded-lg border">
					{children.map((child) => {
						const pending = openFor(child.id);
						return (
							<li key={child.id} className="space-y-3 p-3">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<ChildSummary child={child} />
									{requestable && !pending && editing === null ? (
										<div className={PART_ACTIONS}>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												onClick={() => setEditing({ mode: "requestCorrect", child })}
											>
												<IconPencil className="size-4" aria-hidden="true" />
												{t(
													"settings.profile.personalDetails.request.childCorrect",
													"Request a correction",
												)}
											</Button>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												onClick={() => setEditing({ mode: "requestRemove", child })}
											>
												<IconTrash className="size-4" aria-hidden="true" />
												{t(
													"settings.profile.personalDetails.request.childRemove",
													"Request removal",
												)}
											</Button>
										</div>
									) : null}
								</div>
								{pending ? openPanel(pending) : null}
								{editing?.mode === "requestCorrect" && editing.child.id === child.id ? (
									<ChildForm
										mode="requestCorrect"
										child={child}
										today={today}
										onSaved={done}
										onCancel={() => setEditing(null)}
									/>
								) : null}
								{editing?.mode === "requestRemove" && editing.child.id === child.id ? (
									<RemoveChildForm
										mode="requestRemove"
										child={child}
										onSaved={done}
										onCancel={() => setEditing(null)}
									/>
								) : null}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
