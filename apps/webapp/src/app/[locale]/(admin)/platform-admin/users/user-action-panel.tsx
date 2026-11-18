"use client";

import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { DateTime } from "luxon";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Temporal } from "temporal-polyfill";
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
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
	TFormControl,
	TFormDescription,
	TFormItem,
	TFormLabel,
	TFormMessage,
} from "@/components/ui/tanstack-form";
import { fieldHasError } from "@/components/ui/tanstack-form-utils";
import { Textarea } from "@/components/ui/textarea";
import type { ServerActionResult } from "@/lib/effect/result";
import type { PlatformUser, UserSession } from "@/lib/effect/services/platform-admin.service";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { isAccountAccessRefusal, type ReportAccountAccessRefusal } from "./account-access";
import {
	banUserAction,
	listUserSessionsAction,
	revokeAllUserSessionsAction,
	revokeSessionAction,
	unbanUserAction,
} from "./actions";
import {
	hasAccountCommand,
	reserveAccountCommand,
	useAccountCommandPending,
	useAccountLifetime,
} from "./user-command-lifetime";

type PanelProps = {
	user: PlatformUser;
	actor: string;
	onClose: () => void;
	onAccessRefused: ReportAccountAccessRefusal;
};
type BanDraft = { reason: string; expiry: string };
type BanActivation = BanDraft & { userId: string; epoch: symbol; actor: string };

export function AccountActionPanel({
	user,
	actor,
	mode,
	onClose,
	onAccessRefused,
}: PanelProps & {
	mode: "ban" | "sessions" | "unban";
}) {
	const { t } = useTranslate();
	const pending = useAccountCommandPending();
	const close = () => {
		if (!hasAccountCommand()) onClose();
	};
	const panel = { user, actor, onClose, onAccessRefused };
	return (
		<ActionPanel
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<ActionPanelContent
				size="wide"
				showCloseButton={!pending}
				onEscapeKeyDown={(event) => {
					if (hasAccountCommand()) event.preventDefault();
				}}
				onInteractOutside={(event) => {
					if (hasAccountCommand()) event.preventDefault();
				}}
			>
				<ActionPanelHeader>
					<ActionPanelTitle>
						{mode === "sessions"
							? t("admin:admin.users.sessionsDialog.title", "User Sessions")
							: mode === "ban"
								? t("admin:admin.users.banDialog.title", "Ban User")
								: t("admin:admin.users.unbanTitle", "Unban User")}
					</ActionPanelTitle>
					<ActionPanelDescription className="break-all">{user.email}</ActionPanelDescription>
					<p className="text-sm text-muted-foreground">
						{t("admin:admin.users.platformAuthority", "Platform administrator · All organizations")}
					</p>
				</ActionPanelHeader>
				{mode === "sessions" ? (
					<AccountSessions {...panel} onClose={close} />
				) : mode === "ban" ? (
					<AccountBanForm {...panel} />
				) : (
					<AccountUnban {...panel} />
				)}
			</ActionPanelContent>
		</ActionPanel>
	);
}

function AccountBanForm({ user, actor, onClose, onAccessRefused }: PanelProps) {
	const { t } = useTranslate();
	const lifetime = useAccountLifetime();
	const activation = useRef<BanActivation | null>(null);
	const pending = useAccountCommandPending();
	const queryClient = useQueryClient();
	const [error, setError] = useState<string | null>(null);
	const [focusField, setFocusField] = useState<string | null>(null);
	const form = useForm({
		defaultValues: { reason: "", expiry: "" } satisfies BanDraft,
		onSubmit: async () => {
			const command = activation.current;
			if (
				!command ||
				command.epoch !== lifetime.current ||
				command.actor !== actor ||
				command.userId !== user.id
			)
				return;
			try {
				const result = await banUserAction(command.userId, command.reason, command.expiry || null);
				if (isAccountAccessRefusal(result)) {
					onAccessRefused(result);
					return;
				}
				// Ban can commit before session invalidation fails: always refresh its canonical read.
				void queryClient.invalidateQueries({ queryKey: ["admin-users"] });
				if (command.epoch !== lifetime.current) return;
				if (!result.success) {
					setError(result.error);
					return;
				}
				toast.success(
					t("admin:admin.users.toasts.banned", "User {email} has been banned", {
						email: user.email,
					}),
				);
				onClose();
			} catch {
				if (command.epoch === lifetime.current)
					setError(
						t(
							"admin:admin.users.commandFailed",
							"The request could not be confirmed. Check the account before retrying.",
						),
					);
			}
		},
		onSubmitInvalid: ({ formApi }) => {
			const name = formApi.getFieldMeta("reason")?.errors.length ? "reason" : "expiry";
			setFocusField(name);
		},
	});
	useLayoutEffect(() => {
		form.reset();
		activation.current = null;
		setError(null);
	}, [form]);
	useLayoutEffect(() => {
		if (pending || !focusField) return;
		document.querySelector<HTMLElement>(`[data-platform-ban-form] [name="${focusField}"]`)?.focus();
		setFocusField(null);
	}, [pending, focusField]);
	return (
		<form
			data-platform-ban-form
			className="flex min-h-0 flex-1 flex-col"
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				const epoch = lifetime.current;
				if (!epoch || pending) return;
				const release = reserveAccountCommand();
				if (!release) return;
				// Snapshot the actual DOM and named target BEFORE TanStack's async validation.
				const fields = new FormData(event.currentTarget);
				activation.current = {
					userId: user.id,
					actor,
					epoch,
					reason: String(fields.get("reason") ?? ""),
					expiry: String(fields.get("expiry") ?? ""),
				};
				form.setFieldValue("reason", activation.current.reason);
				form.setFieldValue("expiry", activation.current.expiry);
				setError(null);
				void runWithCleanup(() => form.handleSubmit(), release).catch(() => {
					if (epoch === lifetime.current)
						setError(
							t(
								"admin:admin.users.validationFailed",
								"Could not validate this form. Review the fields and try again.",
							),
						);
				});
			}}
		>
			<ActionPanelBody className="space-y-6">
				<div className="rounded-lg border bg-muted/40 p-4 text-sm space-y-2">
					<p>
						{t(
							"admin:admin.users.banDialog.description",
							"Ban {email} from accessing the platform.",
							{ email: user.email },
						)}
					</p>
					<p>
						{t(
							"admin:admin.users.banEffect",
							"Banning prevents platform access and invalidates existing sessions.",
						)}
					</p>
				</div>
				<form.Field
					name="reason"
					validators={{
						onSubmit: ({ value }) =>
							!value.trim()
								? t("admin:admin.users.reasonRequired", "Enter a reason for this ban.")
								: undefined,
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel required hasError={fieldHasError(field)}>
								{t("admin:admin.users.banDialog.reason", "Reason")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field)}>
								<Textarea
									name="reason"
									autoComplete="off"
									disabled={pending}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</TFormControl>
							<TFormMessage field={field} />
						</TFormItem>
					)}
				</form.Field>
				<form.Field
					name="expiry"
					validators={{
						onSubmit: ({ value }) => {
							if (!value) return undefined;
							try {
								Temporal.PlainDateTime.from(value);
								return undefined;
							} catch {
								return t("admin:admin.users.expiryInvalid", "Enter a valid expiry date and time.");
							}
						},
					}}
				>
					{(field) => (
						<TFormItem>
							<TFormLabel hasError={fieldHasError(field)}>
								{t("admin:admin.users.banDialog.expiry", "Expiry Date (optional)")}
							</TFormLabel>
							<TFormControl hasError={fieldHasError(field)}>
								<Input
									type="datetime-local"
									name="expiry"
									autoComplete="off"
									disabled={pending}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</TFormControl>
							<TFormDescription>
								{t("admin:admin.users.banDialog.permanentBanHint", "Leave empty for permanent ban")}
							</TFormDescription>
							<TFormMessage field={field} />
							<p className="text-sm text-muted-foreground">
								{t(
									"admin:admin.users.expirySemantics",
									"The existing platform server timezone determines this date and time.",
								)}
							</p>
						</TFormItem>
					)}
				</form.Field>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
			</ActionPanelBody>
			<ActionPanelFooter>
				<Button
					type="button"
					variant="outline"
					disabled={pending}
					onClick={() => {
						if (!hasAccountCommand()) onClose();
					}}
				>
					{t("common.cancel", "Cancel")}
				</Button>
				<Button type="submit" variant="destructive" disabled={pending}>
					{pending
						? t("common.saving", "Saving…")
						: t("admin:admin.users.banDialog.confirmButton", "Ban User")}
				</Button>
			</ActionPanelFooter>
		</form>
	);
}

function AccountUnban({ user, onClose, onAccessRefused }: PanelProps) {
	const { t } = useTranslate();
	const { pending, error, command } = useAccountCommand(onAccessRefused);
	return (
		<>
			<ActionPanelBody className="space-y-4">
				<p>
					{t("admin:admin.users.unbanDescription", "Restore platform access for {email}.", {
						email: user.email,
					})}
				</p>
				{user.banReason && <p className="break-words text-sm">{user.banReason}</p>}
				{error && (
					<p role="alert" className="text-destructive">
						{error}
					</p>
				)}
			</ActionPanelBody>
			<ActionPanelFooter>
				<Button
					variant="outline"
					disabled={pending}
					onClick={() => {
						if (!hasAccountCommand()) onClose();
					}}
				>
					{t("common.cancel", "Cancel")}
				</Button>
				<Button
					disabled={pending}
					onClick={() => void command(() => unbanUserAction(user.id), onClose)}
				>
					{t("admin:admin.users.unbanTitle", "Unban User")}
				</Button>
			</ActionPanelFooter>
		</>
	);
}

function useAccountCommand(onAccessRefused: ReportAccountAccessRefusal) {
	const { t } = useTranslate();
	const lifetime = useAccountLifetime();
	const queryClient = useQueryClient();
	const pending = useAccountCommandPending();
	const [error, setError] = useState<string | null>(null);
	const command = async <T,>(action: () => Promise<ServerActionResult<T>>, success: () => void) => {
		const epoch = lifetime.current;
		if (!epoch) return;
		const release = reserveAccountCommand();
		if (!release) return;
		setError(null);
		await runWithCleanup(async () => {
			try {
				const result = await action();
				if (isAccountAccessRefusal(result)) {
					// Presentation can retire before settlement. The refusal still applies to the captured login.
					onAccessRefused(result);
					return;
				}
				void queryClient.invalidateQueries({ queryKey: ["admin-users"] });
				if (epoch !== lifetime.current) return;
				if (!result.success) {
					setError(result.error);
					return;
				}
				toast.success(t("admin:admin.users.commandComplete", "Account action completed"));
				success();
			} catch {
				if (epoch === lifetime.current)
					setError(
						t(
							"admin:admin.users.commandFailed",
							"The request could not be confirmed. Check the account before retrying.",
						),
					);
			}
		}, release);
	};
	return { pending, error, command };
}

function AccountSessions({ user, onClose, onAccessRefused }: PanelProps) {
	const { t } = useTranslate();
	const { pending, error: commandError, command } = useAccountCommand(onAccessRefused);
	const lifetime = useAccountLifetime();
	const readId = useRef(0);
	const [read, setRead] = useState<{
		data: UserSession[] | null;
		loading: boolean;
		error: boolean;
	}>({ data: null, loading: true, error: false });
	const load = useCallback(async () => {
		const id = ++readId.current;
		const epoch = lifetime.current;
		setRead((old) => ({ ...old, loading: true, error: false }));
		try {
			const result = await listUserSessionsAction(user.id);
			if (isAccountAccessRefusal(result)) {
				onAccessRefused(result);
				if (epoch === lifetime.current && id === readId.current)
					setRead({ data: null, loading: false, error: true });
				return;
			}
			if (epoch !== lifetime.current || id !== readId.current) return;
			if (result.success) setRead({ data: result.data, loading: false, error: false });
			else setRead((old) => ({ ...old, loading: false, error: true }));
		} catch {
			if (epoch === lifetime.current && id === readId.current)
				setRead((old) => ({ ...old, loading: false, error: true }));
		}
	}, [lifetime, onAccessRefused, user.id]);
	useEffect(() => {
		setRead({ data: null, loading: true, error: false });
		void load();
		return () => {
			readId.current++;
		};
	}, [load]);
	const disabled = pending || read.loading || read.error;
	return (
		<>
			<ActionPanelBody className="space-y-4">
				{read.error && (
					<div role="alert" className="rounded-lg border border-destructive/40 p-4 space-y-3">
						<p>
							{t(
								"admin:admin.users.sessionsFailed",
								"Could not load sessions. Previously loaded evidence may be out of date.",
							)}
						</p>
						<Button
							variant="outline"
							disabled={pending || read.loading}
							onClick={() => void load()}
						>
							{t("common.retry", "Retry")}
						</Button>
					</div>
				)}
				{read.loading && (
					<div role="status">
						<Skeleton className="h-16 w-full" />
						<span className="sr-only">{t("common.loading", "Loading…")}</span>
					</div>
				)}
				{read.data?.length === 0 && !read.loading && !read.error && (
					<p>{t("admin:admin.users.sessionsDialog.noSessions", "No active sessions")}</p>
				)}
				{read.data?.map((session, index) => (
					<div key={session.id} className="rounded-lg border p-4 space-y-3">
						<div className="break-words text-sm font-medium">
							{session.userAgent ||
								t("admin:admin.users.sessionsDialog.unknownDevice", "Unknown device")}
						</div>
						<p className="break-all text-sm text-muted-foreground">
							{session.ipAddress || t("admin:admin.users.sessionsDialog.unknownIp", "Unknown IP")}
						</p>
						<p className="text-sm text-muted-foreground">
							{t("admin:admin.users.sessionCreated", "Created {date}", {
								date: DateTime.fromJSDate(session.createdAt).toRelative() ?? "",
							})}
						</p>
						<Button
							variant="outline"
							disabled={disabled}
							onClick={() =>
								void command(
									() => revokeSessionAction(session.id),
									() => void load(),
								)
							}
							aria-label={t("admin:admin.users.revokeNumberedSession", "Revoke session {number}", {
								number: index + 1,
							})}
						>
							{t("admin:admin.users.revokeSession", "Revoke session")}
						</Button>
					</div>
				))}
				{commandError && (
					<p role="alert" className="text-sm text-destructive">
						{commandError}
					</p>
				)}
			</ActionPanelBody>
			<ActionPanelFooter>
				<Button
					variant="outline"
					disabled={pending}
					onClick={() => {
						if (!hasAccountCommand()) onClose();
					}}
				>
					{t("common.close", "Close")}
				</Button>
				{Boolean(read.data?.length) && (
					<Button
						variant="destructive"
						disabled={disabled}
						onClick={() =>
							void command(
								() => revokeAllUserSessionsAction(user.id),
								() => void load(),
							)
						}
					>
						{t("admin:admin.users.sessionsDialog.revokeAll", "Revoke All Sessions")}
					</Button>
				)}
			</ActionPanelFooter>
		</>
	);
}
