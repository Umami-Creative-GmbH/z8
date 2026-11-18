"use client";

import { useForm } from "@tanstack/react-form";
import { useTranslate } from "@tolgee/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import {
	listPlatformSystemEmailTemplates,
	resetPlatformSystemEmailTemplate,
	savePlatformSystemEmailTemplate,
	sendPlatformSystemEmailTemplateTest,
} from "@/app/[locale]/(admin)/platform-admin/system-email-templates/actions";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { EmailTemplateEditorDocument, PlatformSystemEmailTemplateKey } from "@/db/schema";
import { useSession } from "@/lib/auth-client";
import type { PlatformSystemEmailTemplateDefinition } from "@/lib/email/system-template-registry";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useRouter } from "@/navigation";
import {
	SystemEmailTemplateEditor,
	type SystemEmailTemplateEditorHandle,
} from "./system-email-template-editor";
import { SystemEmailTemplateList } from "./system-email-template-list";

export interface PlatformSystemEmailTemplateOverride {
	subject: string;
	editorDocument: EmailTemplateEditorDocument;
	html: string;
	plainText: string | null;
	isEnabled: boolean;
}

interface SystemEmailTemplateSettingsClientProps {
	actorId: string;
	sessionId: string;
	initialReadError?: boolean;
	templates: Array<{
		definition: Omit<PlatformSystemEmailTemplateDefinition, "renderDefault"> & {
			starterDraftHtml: string;
			starterDraftPlainText: string;
		};
		override: PlatformSystemEmailTemplateOverride | null;
	}>;
}

type Draft = {
	subject: string;
	html: string;
	plainText: string;
	editorDocument: EmailTemplateEditorDocument;
};

const createDraft = ({
	definition,
	override,
}: SystemEmailTemplateSettingsClientProps["templates"][number]): Draft => ({
	subject: override?.subject ?? definition.defaultSubject,
	html: override?.html ?? definition.starterDraftHtml,
	plainText: override?.plainText ?? definition.starterDraftPlainText,
	editorDocument: override?.editorDocument ?? {
		type: "doc",
		content: [
			{ type: "paragraph", content: [{ type: "text", text: definition.starterDraftPlainText }] },
		],
	},
});

const hasUnchangedDefaultStarterBody = (
	template: SystemEmailTemplateSettingsClientProps["templates"][number],
	draft: Draft,
) =>
	!template.override &&
	draft.html === template.definition.starterDraftHtml &&
	draft.plainText === template.definition.starterDraftPlainText;

type Command = {
	kind: "save" | "test" | "reset";
	key: PlatformSystemEmailTemplateKey;
	sessionId: string;
	generation: number;
	selection: number;
	input: Draft;
	revision: number;
};

type PendingCommand = Pick<Command, "kind" | "key" | "sessionId">;

export function SystemEmailTemplateSettingsClient(props: SystemEmailTemplateSettingsClientProps) {
	// A new login gets a fresh draft workspace. An unsettled global command keeps its lock.
	const [pending, setPending] = useState<PendingCommand | null>(null);
	const reservation = useRef<Command | null>(null);
	const reservedCommand = useCallback(() => reservation.current, []);
	const reserveCommand = (command: Command) => {
		if (reservation.current) return false;
		reservation.current = command;
		setPending({ kind: command.kind, key: command.key, sessionId: command.sessionId });
		return true;
	};
	const releaseCommand = (command: Command) => {
		if (reservation.current !== command) return;
		reservation.current = null;
		setPending(null);
	};
	return (
		<SystemEmailTemplateWorkspace
			key={JSON.stringify([props.actorId, props.sessionId])}
			{...props}
			pending={pending}
			reservedCommand={reservedCommand}
			reserveCommand={reserveCommand}
			releaseCommand={releaseCommand}
		/>
	);
}

function SystemEmailTemplateWorkspace({
	templates: initialTemplates,
	actorId,
	sessionId,
	initialReadError = false,
	pending,
	reservedCommand,
	reserveCommand,
	releaseCommand,
}: SystemEmailTemplateSettingsClientProps & {
	pending: PendingCommand | null;
	reservedCommand: () => Command | null;
	reserveCommand: (command: Command) => boolean;
	releaseCommand: (command: Command) => void;
}) {
	const { t } = useTranslate();
	const { refresh } = useRouter();
	const session = useSession();
	const activeActor = session.data?.user.id;
	const activeSessionId = session.data?.session?.id;
	const admitted =
		!!sessionId &&
		!session.isPending &&
		activeActor === actorId &&
		activeSessionId === sessionId &&
		session.data?.user.role === "admin";
	const pendingHere = pending?.sessionId === sessionId ? pending : null;
	const editorRef = useRef<SystemEmailTemplateEditorHandle>(null);
	const formRef = useRef<HTMLFormElement>(null);
	const [templates, setTemplates] = useState(initialTemplates);
	const [readError, setReadError] = useState(initialReadError);
	const [reading, setReading] = useState(false);
	const [resetOpen, setResetOpen] = useState(false);
	const generation = useRef(0);
	const selection = useRef(0);
	const selectedIdentity = useRef(initialTemplates[0]?.definition.key ?? null);
	const revisions = useRef<Record<string, number>>({});
	const readVersion = useRef(0);
	const activeScope = useRef({ admitted, activeActor, activeSessionId });
	const [feedback, setFeedback] = useState<{
		kind: Command["kind"];
		error: boolean;
		text: string;
	} | null>(null);
	const [selectedKey, setSelectedKey] = useState<PlatformSystemEmailTemplateKey | null>(
		initialTemplates[0]?.definition.key ?? null,
	);
	const [overrideKeys, setOverrideKeys] = useState(
		() =>
			new Set(
				initialTemplates.filter((entry) => entry.override).map((entry) => entry.definition.key),
			),
	);
	const initialDrafts: Record<string, Draft> = Object.fromEntries(
		initialTemplates.map((entry) => [entry.definition.key, createDraft(entry)]),
	);
	const form = useForm({
		defaultValues: { drafts: initialDrafts },
		validators: {
			onSubmit: () => {
				const command = reservedCommand();
				if (command?.kind !== "save" || !visible(command)) return undefined;
				const entry = templates.find((item) => item.definition.key === command.key);
				const errors: string[] = [];
				if (!command.input.subject.trim())
					errors.push(t("admin:admin.systemEmailTemplates.subjectRequired", "Subject is required"));
				if (command.input.subject.length > 180)
					errors.push(
						t(
							"admin:admin.systemEmailTemplates.subjectLength",
							"Subject must be 180 characters or fewer",
						),
					);
				if (!command.input.html.trim())
					errors.push(t("admin:admin.systemEmailTemplates.bodyRequired", "HTML body is required"));
				if (
					entry &&
					!overrideKeys.has(command.key) &&
					hasUnchangedDefaultStarterBody({ ...entry, override: null }, command.input)
				)
					errors.push(
						t(
							"admin:admin.systemEmailTemplates.editBodyBeforeSaving",
							"Edit the email body before saving a first custom template.",
						),
					);
				if (errors.length) {
					setFeedback({ kind: "save", error: true, text: errors.join(" ") });
					queueMicrotask(() => {
						if (
							command.generation !== generation.current ||
							command.selection !== selection.current
						)
							return;
						if (!command.input.subject.trim() || command.input.subject.length > 180)
							editorRef.current?.focusSubject();
						else formRef.current?.querySelector<HTMLTextAreaElement>('[name="html"]')?.focus();
					});
					return errors.join(" ");
				}
				return undefined;
			},
		},
		onSubmit: async () => {
			const command = reservedCommand();
			if (command) await execute(command);
		},
	});

	// Activity cleanup retires feedback and queued activations, never an unsettled transport lock.
	useLayoutEffect(() => {
		activeScope.current = { admitted, activeActor, activeSessionId };
		generation.current += 1;
		readVersion.current += 1;
		setResetOpen(false);
		setFeedback(null);
		if (reservedCommand()?.sessionId === sessionId || initialReadError) setReadError(true);
		return () => {
			generation.current += 1;
			readVersion.current += 1;
		};
	}, [admitted, activeActor, activeSessionId, initialReadError, reservedCommand, sessionId]);

	const effectiveTemplates = templates.map((entry) => ({
		...entry,
		override: overrideKeys.has(entry.definition.key)
			? (entry.override ?? { ...createDraft(entry), isEnabled: true })
			: null,
	}));
	const selectedTemplate =
		effectiveTemplates.find((entry) => entry.definition.key === selectedKey) ?? null;
	const selectedHasOverride = selectedKey ? overrideKeys.has(selectedKey) : false;
	const selectedStatus = selectedHasOverride
		? t("admin:admin.systemEmailTemplates.status.customized", "Customized")
		: t("admin:admin.systemEmailTemplates.status.default", "Default");

	const current = (command: Command) =>
		command.generation === generation.current &&
		activeScope.current.admitted &&
		activeScope.current.activeActor === actorId &&
		activeScope.current.activeSessionId === command.sessionId;
	const visible = (command: Command) =>
		current(command) &&
		command.selection === selection.current &&
		command.key === selectedIdentity.current;
	const outcome = (command: Command, error: boolean, text: string) => {
		if (visible(command)) setFeedback({ kind: command.kind, error, text });
	};
	const execute = async (command: Command) => {
		if (!visible(command)) return;
		const input = { templateKey: command.key, ...command.input };
		const result = await (command.kind === "save"
			? savePlatformSystemEmailTemplate(input, command.sessionId)
			: command.kind === "test"
				? sendPlatformSystemEmailTemplateTest(input, command.sessionId)
				: resetPlatformSystemEmailTemplate(command.key, command.sessionId));
		if (!current(command)) return;
		if (!result.success) {
			outcome(
				command,
				true,
				result.errors?.join(" ") ||
					t(
						"admin:admin.systemEmailTemplates.actionFailed",
						"The action failed. Your draft is retained. Try again.",
					),
			);
			return;
		}
		if (command.kind !== "test") {
			readVersion.current += 1;
			setOverrideKeys((previous) => {
				const next = new Set(previous);
				if (command.kind === "save") next.add(command.key);
				else next.delete(command.key);
				return next;
			});
			if (command.kind === "reset") {
				const entry = templates.find((item) => item.definition.key === command.key);
				if (entry && (revisions.current[command.key] ?? 0) === command.revision)
					form.setFieldValue(`drafts.${command.key}`, createDraft({ ...entry, override: null }));
				if (visible(command)) setResetOpen(false);
			}
			// The mutation result is authoritative; a read failure never masquerades as default.
			try {
				const entries = await listPlatformSystemEmailTemplates(command.sessionId);
				if (current(command) && entries.length)
					setTemplates(entries.map(({ override, ...definition }) => ({ definition, override })));
				else if (current(command)) setReadError(true);
			} catch {
				if (current(command)) setReadError(true);
			}
			if (current(command)) refresh();
		}
		outcome(
			command,
			false,
			command.kind === "save"
				? t("admin:admin.systemEmailTemplates.saved", "System email template saved")
				: command.kind === "reset"
					? t("admin:admin.systemEmailTemplates.reset", "System email template reset to default")
					: t("admin:admin.systemEmailTemplates.testSent", "Test email sent to your account"),
		);
	};
	const activate = (kind: Command["kind"]) => {
		if (
			!admitted ||
			!selectedKey ||
			selectedIdentity.current !== selectedKey ||
			!selectedTemplate ||
			reservedCommand() ||
			reading ||
			(initialReadError && !templates.length)
		)
			return;
		const draft = form.state.values.drafts[selectedKey];
		if (!draft) return;
		const data = formRef.current ? new FormData(formRef.current) : null;
		const command: Command = {
			kind,
			key: selectedKey,
			sessionId,
			generation: generation.current,
			selection: selection.current,
			revision: revisions.current[selectedKey] ?? 0,
			input: structuredClone({
				...draft,
				subject: String(data?.get("subject") ?? draft.subject),
				html: String(data?.get("html") ?? draft.html),
				plainText: String(data?.get("plainText") ?? draft.plainText),
			}),
		};
		if (!reserveCommand(command)) return;
		setFeedback(null);
		void runWithCleanup(
			async () => {
				try {
					const body = await editorRef.current?.snapshotBody();
					if (body) command.input = { ...command.input, ...body };
					if (!visible(command)) return;
					if (kind === "save") await form.handleSubmit();
					else await execute(command);
				} catch {
					outcome(
						command,
						true,
						command.kind === "save"
							? t(
									"admin:admin.systemEmailTemplates.saveRejected",
									"Could not save. Your draft is retained. Try again.",
								)
							: command.kind === "test"
								? t(
										"admin:admin.systemEmailTemplates.testRejected",
										"Could not send the test. Your draft is retained. Try again.",
									)
								: t(
										"admin:admin.systemEmailTemplates.resetRejected",
										"Could not reset. Your draft is retained. Try again.",
									),
					);
				}
			},
			() => releaseCommand(command),
		);
	};
	const retryRead = () => {
		if (!admitted || reading || reservedCommand()) return;
		const version = ++readVersion.current;
		const arrival = generation.current;
		setReading(true);
		void runWithCleanup(
			async () => {
				try {
					const entries = await listPlatformSystemEmailTemplates(sessionId);
					if (version !== readVersion.current || arrival !== generation.current) return;
					if (!entries.length) {
						setReadError(true);
						return;
					}
					const next = entries.map(({ override, ...definition }) => ({ definition, override }));
					setTemplates(next);
					setOverrideKeys(
						new Set(next.filter((entry) => entry.override).map((entry) => entry.definition.key)),
					);
					for (const entry of next)
						if (!form.state.values.drafts[entry.definition.key])
							form.setFieldValue(`drafts.${entry.definition.key}`, createDraft(entry));
					setSelectedKey((key) => key ?? next[0]?.definition.key ?? null);
					if (!selectedIdentity.current) selectedIdentity.current = next[0]?.definition.key ?? null;
					setReadError(false);
				} catch {
					if (version === readVersion.current && arrival === generation.current) setReadError(true);
				}
			},
			() => setReading(false),
		);
	};
	const updateDraft = (key: string, partial: Partial<Draft>) => {
		revisions.current[key] = (revisions.current[key] ?? 0) + 1;
		form.setFieldValue(`drafts.${key}`, (previous) => ({ ...previous, ...partial }));
	};

	const handleInsertVariable = (name: string) => {
		editorRef.current?.insertIntoBody(`{{${name}}}`);
	};

	if (!admitted)
		return (
			<p role="status">
				{t(
					"admin:admin.systemEmailTemplates.sessionUnavailable",
					"Confirm your platform administrator account, then reload this page to continue.",
				)}
			</p>
		);
	if (!selectedTemplate) {
		return (
			<Card>
				<CardContent className="py-10 text-center text-muted-foreground">
					{readError ? (
						<div role="alert">
							{t(
								"admin:admin.systemEmailTemplates.readFailed",
								"Templates could not be loaded. Your existing drafts are retained.",
							)}
							<Button type="button" disabled={reading || !!pending} onClick={retryRead}>
								{t("common.retry", "Retry")}
							</Button>
						</div>
					) : null}
					{!readError
						? t(
								"admin:admin.systemEmailTemplates.empty",
								"No platform system email templates are available.",
							)
						: null}
				</CardContent>
			</Card>
		);
	}

	return (
		<div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(220px,280px)_minmax(0,1fr)]">
			<Card className="gap-4 py-4 shadow-none">
				<CardHeader className="px-4">
					<CardTitle className="text-base">
						{t("admin:admin.systemEmailTemplates.systemTemplates", "System templates")}
					</CardTitle>
				</CardHeader>
				<CardContent className="px-4">
					<SystemEmailTemplateList
						templates={effectiveTemplates}
						selectedKey={selectedTemplate.definition.key}
						onSelect={(key) => {
							selection.current += 1;
							selectedIdentity.current = key as PlatformSystemEmailTemplateKey;
							setSelectedKey(key as PlatformSystemEmailTemplateKey);
							setFeedback(null);
							setResetOpen(false);
						}}
					/>
				</CardContent>
			</Card>

			<Card className="min-w-0 shadow-none">
				<CardHeader className="gap-4 sm:flex-row sm:items-start sm:justify-between">
					<div className="space-y-2">
						<h2 className="font-semibold text-xl">{selectedTemplate.definition.label}</h2>
						<p className="text-muted-foreground text-sm leading-6">
							{selectedTemplate.definition.description}
						</p>
					</div>
					<Badge variant="outline" className="h-7 px-3">
						{selectedStatus}
					</Badge>
				</CardHeader>
				<CardContent className="min-w-0 space-y-6">
					{readError ? (
						<div role="alert" className="rounded-lg border p-3 text-sm">
							{t(
								"admin:admin.systemEmailTemplates.readFailed",
								"Templates could not be loaded. Your existing drafts are retained.",
							)}
							<Button
								type="button"
								variant="outline"
								disabled={reading || !!pending}
								onClick={retryRead}
							>
								{t("common.retry", "Retry")}
							</Button>
						</div>
					) : null}
					<form
						ref={formRef}
						aria-label={selectedTemplate.definition.label}
						noValidate
						onSubmit={(event) => {
							event.preventDefault();
							activate("save");
						}}
					>
						<fieldset className="min-w-0 space-y-6" disabled={pendingHere?.kind === "reset"}>
							<legend className="sr-only">{selectedTemplate.definition.label}</legend>
							<div className="rounded-xl border bg-muted/25 p-4 text-sm">
								<p className="font-medium">
									{t("admin:admin.systemEmailTemplates.defaultFallback", "Default fallback")}
								</p>
								<p className="mt-1 text-muted-foreground">
									{t(
										"admin:admin.systemEmailTemplates.defaultFallbackDescription",
										"If this template uses the system default, Z8 sends the platform copy and subject:",
									)}{" "}
									<span className="font-medium text-foreground">
										{selectedTemplate.definition.defaultSubject}
									</span>
								</p>
							</div>

							<form.Field name={`drafts.${selectedTemplate.definition.key}`}>
								{(field) => (
									<SystemEmailTemplateEditor
										key={selectedTemplate.definition.key}
										ref={editorRef}
										definition={selectedTemplate.definition}
										subject={field.state.value.subject}
										html={field.state.value.html}
										plainText={field.state.value.plainText}
										editorDocument={field.state.value.editorDocument}
										variables={selectedTemplate.definition.variables}
										onSubjectChange={(subject) =>
											updateDraft(selectedTemplate.definition.key, { subject })
										}
										onHtmlChange={(html) => updateDraft(selectedTemplate.definition.key, { html })}
										onPlainTextChange={(plainText) =>
											updateDraft(selectedTemplate.definition.key, { plainText })
										}
										onEditorDocumentChange={(editorDocument) =>
											updateDraft(selectedTemplate.definition.key, { editorDocument })
										}
										onInsertVariable={handleInsertVariable}
										onSubjectFocus={() => undefined}
									/>
								)}
							</form.Field>
							{feedback && !resetOpen ? (
								<p
									role={feedback.error ? "alert" : "status"}
									className="rounded-lg border p-3 text-sm"
								>
									{feedback.text}
								</p>
							) : null}
							{pendingHere ? (
								<p role="status" className="text-sm text-muted-foreground">
									{t(
										"admin:admin.systemEmailTemplates.pending",
										"Action in progress for {template}",
										{
											template:
												templates.find((entry) => entry.definition.key === pendingHere.key)
													?.definition.label ?? pendingHere.key,
										},
									)}
								</p>
							) : null}

							<div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end">
								<AlertDialog
									open={resetOpen}
									onOpenChange={(open, details) => {
										if (reservedCommand()) {
											details.cancel();
											return;
										}
										setResetOpen(open);
									}}
								>
									<AlertDialogTrigger asChild>
										<Button
											type="button"
											variant="outline"
											disabled={!!pending || reading || !selectedHasOverride}
										>
											{t(
												"admin:admin.systemEmailTemplates.actions.reset",
												"Reset to system template",
											)}
										</Button>
									</AlertDialogTrigger>
									<AlertDialogContent
										onEscapeKeyDown={(event) => {
											if (reservedCommand()) event.preventDefault();
										}}
									>
										<AlertDialogHeader>
											<AlertDialogTitle>
												{t(
													"admin:admin.systemEmailTemplates.resetDialog.title",
													"Reset Platform System Template?",
												)}
											</AlertDialogTitle>
											<p className="font-medium">{selectedTemplate.definition.label}</p>
											<AlertDialogDescription>
												{t(
													"admin:admin.systemEmailTemplates.resetDialog.description",
													"This deletes the global platform override for this system email template and restores the built-in subject and body. Live billing and system emails will use the default platform copy after reset.",
												)}
											</AlertDialogDescription>
										</AlertDialogHeader>
										{feedback?.kind === "reset" ? (
											<p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
										) : null}
										<AlertDialogFooter>
											<AlertDialogCancel disabled={!!pending}>
												{t("common.cancel", "Cancel")}
											</AlertDialogCancel>
											<Button
												type="button"
												onClick={(event) => {
													event.preventDefault();
													activate("reset");
												}}
												disabled={!!pending}
											>
												{t(
													"admin:admin.systemEmailTemplates.resetDialog.confirm",
													"Reset platform system template",
												)}
											</Button>
										</AlertDialogFooter>
									</AlertDialogContent>
								</AlertDialog>
								<Button
									type="button"
									variant="secondary"
									onClick={() => activate("test")}
									disabled={!!pending || reading}
								>
									{t("admin:admin.systemEmailTemplates.actions.sendTest", "Send test")}
								</Button>
								<Button type="submit" disabled={!!pending || reading}>
									{t("admin:admin.systemEmailTemplates.actions.save", "Save")}
								</Button>
							</div>
						</fieldset>
					</form>
				</CardContent>
			</Card>
		</div>
	);
}

export function SystemEmailTemplatePageLoading() {
	const { t } = useTranslate();
	return (
		<div className="space-y-3">
			<h1 className="font-semibold text-2xl tracking-tight">
				{t("admin:admin.systemEmailTemplates.title", "System Email Templates")}
			</h1>
			<p role="status" className="text-muted-foreground">
				{t("admin:admin.systemEmailTemplates.loading", "Loading platform system templates…")}
			</p>
		</div>
	);
}
