"use client";

import { useTranslate } from "@tolgee/react";

import "@react-email/editor/themes/default.css";
import type { EmailEditorRef } from "@react-email/editor";
import { IconLanguage } from "@tabler/icons-react";
import dynamic from "next/dynamic";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { VariablePalette } from "@/components/settings/email-templates/variable-palette";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createEditorPlainText } from "@/lib/email/editor-plain-text";
import type { EmailTemplateVariableDefinition } from "@/lib/email/template-registry";

type EmailTemplateEditorDefinition = {
	key: string;
	category: string;
	label: string;
	description: string;
	defaultSubject: string;
	variables: EmailTemplateVariableDefinition[];
};

const ReactEmailEditor = dynamic(
	() => import("@react-email/editor").then((module) => module.EmailEditor),
	{
		ssr: false,
		loading: EmailEditorLoading,
	},
);

function EmailEditorLoading() {
	const { t } = useTranslate();
	return (
		<div className="flex min-h-56 items-center justify-center rounded-lg border bg-muted/30 text-muted-foreground text-sm">
			{t("settings.emailTemplates.editor.loading", "Loading email editor…")}
		</div>
	);
}

interface SystemEmailTemplateEditorProps {
	ref?: Ref<SystemEmailTemplateEditorHandle>;
	definition: EmailTemplateEditorDefinition;
	subject: string;
	html: string;
	plainText: string;
	editorDocument: Record<string, unknown>;
	onSubjectChange: (value: string) => void;
	onHtmlChange: (value: string) => void;
	onPlainTextChange: (value: string) => void;
	onEditorDocumentChange: (value: Record<string, unknown>) => void;
	variables: EmailTemplateVariableDefinition[];
	onInsertVariable: (name: string) => void;
	onSubjectFocus?: () => void;
}

export interface SystemEmailTemplateEditorHandle {
	snapshotBody: () => Promise<{
		html: string;
		plainText: string;
		editorDocument: Record<string, unknown>;
	} | null>;
	focusSubject: () => void;
	insertIntoBody: (value: string) => void;
	insertIntoSubject: (value: string) => void;
}

export function SystemEmailTemplateEditor({
	ref,
	definition,
	subject,
	html,
	plainText,
	editorDocument,
	onSubjectChange,
	onHtmlChange,
	onPlainTextChange,
	onEditorDocumentChange,
	variables,
	onInsertVariable,
	onSubjectFocus,
}: SystemEmailTemplateEditorProps) {
	const { t } = useTranslate();
	const bodyEditorRef = useRef<EmailEditorRef>(null);
	const subjectRef = useRef<HTMLInputElement>(null);
	const updateVersionRef = useRef(0);
	const pendingUpdate = useRef<Promise<{
		html: string;
		plainText: string;
		editorDocument: Record<string, unknown>;
	} | null> | null>(null);
	useLayoutEffect(
		() => () => {
			updateVersionRef.current += 1;
		},
		[],
	);

	useImperativeHandle(ref, () => ({
		snapshotBody: () => pendingUpdate.current ?? Promise.resolve(null),
		focusSubject: () => subjectRef.current?.focus(),
		insertIntoBody: (value) => {
			bodyEditorRef.current?.editor?.chain().focus().insertContent(value).run();
		},
		insertIntoSubject: (value) => {
			const input = subjectRef.current;
			const start = input?.selectionStart ?? subject.length;
			const end = input?.selectionEnd ?? start;
			const nextSubject = `${subject.slice(0, start)}${value}${subject.slice(end)}`;
			onSubjectChange(nextSubject);
			queueMicrotask(() => {
				input?.focus();
				input?.setSelectionRange(start + value.length, start + value.length);
			});
		},
	}));

	return (
		<div className="space-y-5">
			<p className="flex items-start gap-2 rounded-lg border bg-muted/30 p-3 text-muted-foreground text-xs">
				<IconLanguage aria-hidden="true" className="mt-px size-4 shrink-0" />
				<span>
					{t(
						"settings.emailTemplates.editor.singleLanguageNote",
						"A custom template goes to every recipient as written, whatever their language. Without one, Z8 sends its translated default email.",
					)}
				</span>
			</p>

			<div className="grid gap-2">
				<Label htmlFor="email-template-subject">
					{t("settings.emailTemplates.editor.subject", "Subject")}
				</Label>
				<Input
					ref={subjectRef}
					id="email-template-subject"
					name="subject"
					autoComplete="off"
					value={subject}
					onChange={(event) => onSubjectChange(event.target.value)}
					onFocus={onSubjectFocus}
					placeholder={definition.defaultSubject}
				/>
			</div>

			<div className="grid min-w-0 grid-cols-1 gap-3">
				<div className="space-y-1">
					<p id="email-template-body-label" className="font-medium text-sm leading-none">
						{t("settings.emailTemplates.editor.emailBody", "Email body")}
					</p>
					<p id="email-template-body-description" className="text-muted-foreground text-xs">
						{t(
							"settings.emailTemplates.editor.bodyDescription",
							"Compose the rich HTML email sent for this system event.",
						)}
					</p>
				</div>
				<div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
					<fieldset
						aria-labelledby="email-template-body-label"
						aria-describedby="email-template-body-description"
						className="min-w-0 rounded-xl border bg-background p-2 focus-within:ring-2 focus-within:ring-ring/50"
					>
						<ReactEmailEditor
							ref={bodyEditorRef}
							onReady={(handle) =>
								handle.editor?.setOptions({
									editorProps: {
										attributes: {
											"aria-labelledby": "email-template-body-label",
											"aria-describedby": "email-template-body-description",
										},
									},
								})
							}
							content={editorDocument}
							placeholder={t(
								"settings.emailTemplates.editor.bodyPlaceholder",
								"Write the operational email body...",
							)}
							className="min-h-64 min-w-0 max-w-full [&_.ProseMirror]:max-w-full [&_.node-container]:max-w-full [&_.ProseMirror]:min-h-64 [&_.ProseMirror]:!bg-background [&_.ProseMirror]:p-3 [&_.ProseMirror]:text-foreground [&_.ProseMirror]:caret-foreground [&_.ProseMirror]:outline-none dark:[&_.ProseMirror]:!bg-card"
							onUpdate={(editorRef: EmailEditorRef) => {
								const version = ++updateVersionRef.current;
								const update = Promise.all([
									editorRef.getEmail(),
									Promise.resolve(editorRef.getJSON()),
								])
									.then(async ([email, json]) => {
										const body = {
											html: email.html,
											plainText: await createEditorPlainText(email),
											editorDocument: json as Record<string, unknown>,
										};
										if (version === updateVersionRef.current) {
											onHtmlChange(body.html);
											onPlainTextChange(body.plainText);
											onEditorDocumentChange(body.editorDocument);
										}
										return body;
									})
									.catch(() => null);
								pendingUpdate.current = update;
							}}
						/>
					</fieldset>
					<VariablePalette variables={variables} onInsert={onInsertVariable} />
				</div>
			</div>

			<div className="grid gap-2">
				<Label htmlFor="email-template-html-fallback">
					{t("settings.emailTemplates.editor.htmlFallback", "HTML fallback")}
				</Label>
				<Textarea
					id="email-template-html-fallback"
					name="html"
					autoComplete="off"
					value={html}
					onChange={(event) => {
						updateVersionRef.current += 1;
						pendingUpdate.current = null;
						onHtmlChange(event.target.value);
					}}
					className="min-h-24 font-mono text-xs"
				/>
				<p className="text-muted-foreground text-xs">
					{t(
						"settings.emailTemplates.editor.fallbackDescription",
						"Used for validation and as a safe fallback if the visual editor cannot render.",
					)}
				</p>
			</div>

			<div className="grid gap-2">
				<Label htmlFor="email-template-plain-text">
					{t("admin:admin.systemEmailTemplates.plainText", "Plain text")}
				</Label>
				<Textarea
					id="email-template-plain-text"
					name="plainText"
					autoComplete="off"
					value={plainText}
					onChange={(event) => {
						updateVersionRef.current += 1;
						pendingUpdate.current = null;
						onPlainTextChange(event.target.value);
					}}
					className="min-h-24"
				/>
			</div>
		</div>
	);
}
