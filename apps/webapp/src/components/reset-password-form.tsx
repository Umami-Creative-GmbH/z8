"use client";

import { IconCheck, IconLoader2 } from "@tabler/icons-react";
import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import {
	PasswordStrengthIndicator,
	PasswordVisibilityInput,
} from "@/components/auth/password-fields";
import { Button } from "@/components/ui/button";
import { TFormControl, TFormItem, TFormLabel, TFormMessage } from "@/components/ui/tanstack-form";
import { useBranding } from "@/lib/auth/domain-auth-context";
import { getAuthErrorMessage } from "@/lib/auth/error-message";
import { loadAuthPageClient } from "@/lib/auth/load-auth-page-client";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { passwordSchema } from "@/lib/validations/password";
import { Link } from "@/navigation";
import { AuthFormWrapper } from "./auth-form-wrapper";
import { AuthContentLoading } from "./shells/auth-content-loading";

const resetPasswordSchema = z
	.object({
		password: passwordSchema,
		confirmPassword: z.string().min(1, "Please confirm your password"),
	})
	.refine((data) => data.password === data.confirmPassword, {
		message: "Passwords do not match",
		path: ["confirmPassword"],
	});

type Translate = ReturnType<typeof useTranslate>["t"];
type WrapperProps = React.ComponentProps<"div">;
const recoveryLinkClassName =
	"rounded-sm underline underline-offset-4 outline-offset-4 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring";

function useOutcomeFocus() {
	return useCallback((node: HTMLDivElement | null) => node?.focus(), []);
}

function getFieldError(errors: unknown[]): string | undefined {
	const error = errors[0];
	if (typeof error === "string") {
		return error;
	}
	if (error && typeof error === "object" && "message" in error) {
		return String(error.message);
	}
	return undefined;
}

function validateResetPasswordField(
	values: { password: string; confirmPassword: string },
	field: "password" | "confirmPassword",
) {
	const result = resetPasswordSchema.safeParse(values);
	if (result.success) {
		return undefined;
	}
	return result.error.issues.reduce<string | undefined>(
		(message, issue) => (issue.path[0] === field ? issue.message : message),
		undefined,
	);
}

function ResetLinkError({
	className,
	message,
	t,
	...props
}: WrapperProps & { message: string; t: Translate }) {
	const branding = useBranding();
	const focusOutcome = useOutcomeFocus();
	return (
		<AuthFormWrapper
			branding={branding}
			className={className}
			title={t("auth.reset-password-invalid", "Invalid reset link")}
			{...props}
		>
			<div
				role="alert"
				ref={focusOutcome}
				tabIndex={-1}
				className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm leading-relaxed outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
			>
				{message}
			</div>
			<div className="text-center text-sm">
				<Link className={recoveryLinkClassName} href="/forgot-password">
					{t("auth.request-new-reset", "Request a new reset link")}
				</Link>
			</div>
		</AuthFormWrapper>
	);
}

function ResetPasswordSuccess({ className, t, ...props }: WrapperProps & { t: Translate }) {
	const branding = useBranding();
	const focusOutcome = useOutcomeFocus();
	return (
		<AuthFormWrapper
			branding={branding}
			className={className}
			title={t("auth.password-reset-success", "Password reset successful")}
			{...props}
		>
			<div
				role="status"
				ref={focusOutcome}
				tabIndex={-1}
				className="flex items-start gap-3 rounded-lg border bg-muted/50 p-4 text-sm leading-relaxed outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
			>
				<IconCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
				<p>
					{t(
						"auth.password-reset-success-message",
						"Your password has been reset successfully. You can now sign in with your new password.",
					)}
				</p>
			</div>
			<Button asChild className="w-full">
				<Link href="/sign-in">{t("auth.sign-in", "Sign in")}</Link>
			</Button>
		</AuthFormWrapper>
	);
}

type Activation = {
	live: () => boolean;
	payload: { newPassword: string; token: string } | null;
	dispatched: boolean;
	valid: boolean;
};
type SubmissionGate = {
	pending: boolean;
	reserve: (activation: Activation) => boolean;
	contains: (activation: Activation) => boolean;
	release: (activation: Activation) => void;
};

function useResetPasswordForm(token: string, t: Translate, gate: SubmissionGate) {
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState(false);
	const [invalidLink, setInvalidLink] = useState(false);
	const [uncertainty, setUncertainty] = useState<"none" | "pending" | "unknown">("none");
	const scope = useRef({ live: false });
	const activation = useRef<Activation | null>(null);
	const invalidFocus = useRef<HTMLFormElement | null>(null);
	useLayoutEffect(() => {
		if (!gate.pending) {
			invalidFocus.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
			invalidFocus.current = null;
		}
	}, [gate.pending]);
	useLayoutEffect(() => {
		const current = { live: true };
		scope.current = current;
		return () => {
			current.live = false;
			if (activation.current?.dispatched) {
				setUncertainty((previous) => (previous === "unknown" ? previous : "pending"));
			}
		};
	}, []);
	const form = useForm({
		defaultValues: { password: "", confirmPassword: "" },
		onSubmit: async () => {
			const submitted = activation.current;
			const payload = submitted?.payload;
			if (!submitted?.live() || !submitted.valid || !payload || !gate.contains(submitted)) return;
			setError(null);
			const transportError = t("auth.reset-password-error", "An error occurred. Please try again.");
			try {
				const client = await loadAuthPageClient();
				if (!submitted.live()) return;
				submitted.payload = null;
				submitted.dispatched = true;
				const response = await client.resetPassword(payload);
				submitted.dispatched = false;
				if (!response.error) {
					if (submitted.live()) setSuccess(true);
					else setUncertainty("unknown");
					return;
				}
				const status = response.error.status;
				if (status === 0 || status === 408 || (status >= 500 && status < 600)) {
					setUncertainty("unknown");
					if (submitted.live()) setError(transportError);
					return;
				}
				setUncertainty((previous) => (previous === "pending" ? "none" : previous));
				if (!submitted.live()) return;
				if (response.error.code === "INVALID_TOKEN") setInvalidLink(true);
				else
					setError(
						getAuthErrorMessage(
							response.error,
							t("auth.reset-password-failed", "Failed to reset password. Please try again."),
						),
					);
			} catch {
				if (submitted.dispatched) {
					submitted.dispatched = false;
					setUncertainty("unknown");
				}
				if (submitted.live()) setError(transportError);
			}
		},
	});
	const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		event.stopPropagation();
		if (success || !scope.current.live) return;
		const element = event.currentTarget;
		const currentScope = scope.current;
		const values = { ...form.state.values };
		const submitted: Activation = {
			live: () => currentScope.live,
			payload: { newPassword: values.password, token },
			dispatched: false,
			valid: resetPasswordSchema.safeParse(values).success,
		};
		if (!gate.reserve(submitted)) return;
		activation.current = submitted;
		await runWithCleanup(
			async () => {
				await form.handleSubmit();
				if (submitted.live()) {
					invalidFocus.current = element;
				}
			},
			() => {
				submitted.payload = null;
				if (activation.current === submitted) activation.current = null;
				gate.release(submitted);
			},
		);
	};
	return {
		clearError: () => setError(null),
		error,
		form,
		success,
		invalidLink,
		uncertain: uncertainty !== "none",
		handleSubmit,
		pending: gate.pending,
	};
}

type ResetPasswordController = ReturnType<typeof useResetPasswordForm>;

function NewPasswordField({
	controller,
	t,
}: {
	controller: ResetPasswordController;
	t: Translate;
}) {
	return (
		<controller.form.Field
			name="password"
			validators={{
				onChange: passwordSchema,
				onSubmit: ({ value }) =>
					validateResetPasswordField(
						{
							password: value,
							confirmPassword: controller.form.getFieldValue("confirmPassword"),
						},
						"password",
					),
			}}
		>
			{(field) => {
				const error = getFieldError(field.state.meta.errors);
				return (
					<TFormItem className="gap-3">
						<TFormLabel hasError={Boolean(error)}>
							{t("auth.new-password", "New Password")}
						</TFormLabel>
						<TFormControl hasError={Boolean(error)}>
							<PasswordVisibilityInput
								disabled={controller.pending}
								name={field.name}
								autoComplete="new-password"
								onBlur={field.handleBlur}
								onChange={(event) => {
									field.handleChange(event.target.value);
									controller.clearError();
								}}
								required
								value={field.state.value}
							/>
						</TFormControl>
						<PasswordStrengthIndicator password={field.state.value} />
						<TFormMessage>{error}</TFormMessage>
					</TFormItem>
				);
			}}
		</controller.form.Field>
	);
}

function ConfirmPasswordField({
	controller,
	t,
}: {
	controller: ResetPasswordController;
	t: Translate;
}) {
	return (
		<controller.form.Field
			name="confirmPassword"
			validators={{
				onChangeListenTo: ["password"],
				onChange: ({ value }) =>
					value === controller.form.getFieldValue("password")
						? undefined
						: t("auth.passwords-no-match", "Passwords do not match"),
				onSubmit: ({ value }) =>
					validateResetPasswordField(
						{
							password: controller.form.getFieldValue("password"),
							confirmPassword: value,
						},
						"confirmPassword",
					),
			}}
		>
			{(field) => {
				const error = getFieldError(field.state.meta.errors);
				return (
					<TFormItem className="gap-3">
						<TFormLabel hasError={Boolean(error)}>
							{t("auth.confirm-new-password", "Confirm New Password")}
						</TFormLabel>
						<TFormControl hasError={Boolean(error)}>
							<PasswordVisibilityInput
								disabled={controller.pending}
								name={field.name}
								autoComplete="new-password"
								onBlur={field.handleBlur}
								onChange={(event) => {
									field.handleChange(event.target.value);
									controller.clearError();
								}}
								required
								value={field.state.value}
							/>
						</TFormControl>
						<TFormMessage>{error}</TFormMessage>
					</TFormItem>
				);
			}}
		</controller.form.Field>
	);
}

function ResetPasswordEditor({
	className,
	t,
	token,
	gate,
	...props
}: WrapperProps & { t: Translate; token: string; gate: SubmissionGate }) {
	const controller = useResetPasswordForm(token, t, gate);
	const branding = useBranding();

	if (controller.success) {
		return <ResetPasswordSuccess className={className} t={t} {...props} />;
	}
	if (controller.invalidLink) {
		return (
			<ResetLinkError
				t={t}
				{...props}
				className={className}
				message={t(
					"auth.reset-password-invalid-message",
					"This password reset link is invalid or has expired. Please request a new one.",
				)}
			/>
		);
	}

	return (
		<AuthFormWrapper
			branding={branding}
			className={className}
			formProps={{
				noValidate: true,
				"aria-busy": controller.pending,
				onSubmit: controller.handleSubmit,
			}}
			title={t("auth.reset-your-password", "Reset your password")}
			{...props}
		>
			<p className="text-balance text-muted-foreground text-center text-sm">
				{t("auth.enter-new-password", "Enter your new password below.")}
			</p>
			{controller.error ? (
				<div
					role="alert"
					className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-destructive text-sm break-words"
				>
					{controller.error}
				</div>
			) : null}
			{controller.uncertain ? (
				<div role="status" className="rounded-lg border bg-muted/50 p-3 text-sm leading-relaxed">
					{t(
						"auth.reset-password-uncertain",
						"A previous reset request may have completed. Try signing in or request a new reset link.",
					)}{" "}
					<Link className={recoveryLinkClassName} href="/forgot-password">
						{t("auth.request-new-reset", "Request a new reset link")}
					</Link>
				</div>
			) : null}
			<NewPasswordField controller={controller} t={t} />
			<ConfirmPasswordField controller={controller} t={t} />
			<Button
				className="h-auto min-h-10 w-full whitespace-normal"
				disabled={controller.pending}
				type="submit"
			>
				{controller.pending ? (
					<>
						<IconLoader2
							aria-hidden="true"
							className="size-4 animate-spin motion-reduce:animate-none"
						/>
						{t("common.loading", "Loading…")}
					</>
				) : (
					t("auth.reset-password-button", "Reset Password")
				)}
			</Button>
			<div role="status" className="sr-only">
				{controller.pending ? t("common.loading", "Loading…") : null}
			</div>
			<div className="text-center text-sm">
				{t("auth.remember-password", "Remember your password?")}{" "}
				<Link className={recoveryLinkClassName} href="/sign-in">
					{t("auth.sign-in", "Sign in")}
				</Link>
			</div>
		</AuthFormWrapper>
	);
}

function ResetPasswordFormContent(props: WrapperProps) {
	const { t } = useTranslate();
	const searchParams = useSearchParams();
	const token = searchParams.get("token");
	const flight = useRef<Activation | null>(null);
	const [pending, setPending] = useState(false);
	const reserve = useCallback((activation: Activation) => {
		if (flight.current) return false;
		flight.current = activation;
		setPending(true);
		return true;
	}, []);
	const contains = useCallback((activation: Activation) => flight.current === activation, []);
	const release = useCallback((activation: Activation) => {
		if (flight.current !== activation) return;
		flight.current = null;
		setPending(false);
	}, []);

	if (searchParams.get("error") === "INVALID_TOKEN") {
		return (
			<ResetLinkError
				message={t(
					"auth.reset-password-invalid-message",
					"This password reset link is invalid or has expired. Please request a new one.",
				)}
				t={t}
				{...props}
			/>
		);
	}

	if (!token) {
		return (
			<ResetLinkError
				message={t(
					"auth.reset-password-no-token-message",
					"No reset token found. Please request a new password reset link.",
				)}
				t={t}
				{...props}
			/>
		);
	}

	return (
		<ResetPasswordEditor
			key={token}
			t={t}
			token={token}
			gate={{ pending, reserve, contains, release }}
			{...props}
		/>
	);
}

export function ResetPasswordForm(props: WrapperProps) {
	return (
		<Suspense fallback={<AuthContentLoading />}>
			<ResetPasswordFormContent {...props} />
		</Suspense>
	);
}
