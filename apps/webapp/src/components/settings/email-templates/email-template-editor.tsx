"use client";

import { useTranslate } from "@tolgee/react";

import "@react-email/editor/themes/default.css";
import type { EmailEditorRef } from "@react-email/editor";
import { IconLanguage } from "@tabler/icons-react";
import dynamic from "next/dynamic";
import { type Ref, useImperativeHandle, useRef } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { EmailTemplateVariableDefinition } from "@/lib/email/template-registry";
import { cn } from "@/lib/utils";
import { VariablePalette } from "./variable-palette";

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

interface EmailTemplateEditorProps {
	ref?: Ref<EmailTemplateEditorHandle>;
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
	/**
	 * The variables sit beside the editor when the page's `main` container has room,
	 * instead of when the screen is wide. Only for pages that have one (#2395).
	 */
	inPageContainer?: boolean;
}

export interface EmailTemplateEditorHandle {
	focusSubject: () => void;
	insertIntoBody: (value: string) => void;
	insertIntoSubject: (value: string) => void;
}

export function EmailTemplateEditor({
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
	inPageContainer = false,
}: EmailTemplateEditorProps) {
	const { t } = useTranslate();
	const bodyEditorRef = useRef<EmailEditorRef>(null);
	const subjectRef = useRef<HTMLInputElement>(null);
	const updateVersionRef = useRef(0);

	useImperativeHandle(ref, () => ({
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
					<p
						id="email-template-body-label"
						className="font-medium text-sm leading-none"
					>
						{t("settings.emailTemplates.editor.emailBody", "Email body")}
					</p>
					<p
						id="email-template-body-description"
						className="text-muted-foreground text-xs"
					>
						{t(
							"settings.emailTemplates.editor.bodyDescription",
							"Compose the rich HTML email sent for this system event.",
						)}
					</p>
				</div>
				<div
					className={cn(
						"grid min-w-0 grid-cols-1 gap-4",
						inPageContainer
							? "@6xl/main:grid-cols-[minmax(0,1fr)_260px]"
							: "xl:grid-cols-[minmax(0,1fr)_260px]",
					)}
				>
					<fieldset
						aria-labelledby="email-template-body-label"
						aria-describedby="email-template-body-description"
						className="min-w-0 rounded-xl border bg-background p-2"
					>
						<ReactEmailEditor
							ref={bodyEditorRef}
							content={editorDocument}
							placeholder={t(
								"settings.emailTemplates.editor.bodyPlaceholder",
								"Write the operational email body...",
							)}
							className="min-h-64 min-w-0 max-w-full [&_.ProseMirror]:max-w-full [&_.node-container]:max-w-full [&_.ProseMirror]:min-h-64 [&_.ProseMirror]:!bg-background [&_.ProseMirror]:p-3 [&_.ProseMirror]:text-foreground [&_.ProseMirror]:caret-foreground [&_.ProseMirror]:outline-none dark:[&_.ProseMirror]:!bg-card"
							onUpdate={async (editorRef: EmailEditorRef) => {
								const updateVersion = updateVersionRef.current + 1;
								updateVersionRef.current = updateVersion;
								const [email, json] = await Promise.all([
									editorRef.getEmail(),
									Promise.resolve(editorRef.getJSON()),
								]);
								const isLatestUpdate =
									updateVersion === updateVersionRef.current;
								if (!isLatestUpdate) {
									return;
								}
								onHtmlChange(email.html);
								onPlainTextChange(email.text);
								onEditorDocumentChange(json as Record<string, unknown>);
							}}
						/>
					</fieldset>
					<VariablePalette
						variables={variables}
						onInsert={onInsertVariable}
						inPageContainer={inPageContainer}
					/>
				</div>
			</div>

			<div className="grid gap-2">
				<Label htmlFor="email-template-html-fallback">
					{t("settings.emailTemplates.editor.htmlFallback", "HTML fallback")}
				</Label>
				<Textarea
					id="email-template-html-fallback"
					name="htmlFallback"
					value={html}
					onChange={(event) => onHtmlChange(event.target.value)}
					spellCheck={false}
					aria-describedby="email-template-html-fallback-description"
					className="min-h-24 font-mono text-xs"
				/>
				<p
					id="email-template-html-fallback-description"
					className="text-muted-foreground text-xs"
				>
					{t(
						"settings.emailTemplates.editor.fallbackDescription",
						"Used for validation and as a safe fallback if the visual editor cannot render.",
					)}
				</p>
			</div>

			<input type="hidden" value={plainText} readOnly />
		</div>
	);
}
