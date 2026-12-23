import { IconAlertTriangle } from "@tabler/icons-react";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { InfoHeader } from "@/components/info-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import {
	getLegalLanguage,
	LEGAL_DOCUMENTS,
	LEGAL_PLACEHOLDER,
	type LegalDocumentId,
} from "@/lib/legal/documents";
import type { LegalBlock, LegalDocument } from "@/lib/legal/types";
import { ALL_LANGUAGES } from "@/tolgee/shared";

// Part of the documents, which exist in these two languages only.
const DRAFT_NOTICE = {
	de: {
		title: "Entwurf",
		text: "Dieses Dokument ist ein unverbindlicher Entwurf. Markierte Angaben fehlen noch, und eine rechtliche Prüfung steht aus.",
	},
	en: {
		title: "Draft",
		text: "This document is a non-binding draft. Highlighted details are still missing, and it has not been legally reviewed.",
	},
} as const;

type LegalDocumentPageProps = {
	document: LegalDocumentId;
	params: Promise<{ locale: string }>;
};

const SURFACE_CLASS_NAME =
	"w-full rounded-xl border bg-card p-5 text-card-foreground shadow-sm sm:p-8";

export function LegalDocumentPage(props: LegalDocumentPageProps) {
	return (
		<Suspense fallback={<LegalDocumentLoading />}>
			<LegalDocumentContent {...props} />
		</Suspense>
	);
}

function LegalDocumentLoading() {
	return (
		<div className={`${SURFACE_CLASS_NAME} min-h-[38rem] space-y-5`} aria-busy="true">
			<Skeleton className="mx-auto h-8 w-56" />
			<Skeleton className="h-16 w-full" />
			<Skeleton className="h-72 w-full" />
		</div>
	);
}

export async function LegalDocumentContent({ document: id, params }: LegalDocumentPageProps) {
	const { locale } = await params;
	if (!ALL_LANGUAGES.includes(locale)) {
		notFound();
	}

	const document: LegalDocument = LEGAL_DOCUMENTS[id];
	const language = getLegalLanguage(locale);
	const notice = DRAFT_NOTICE[language];

	return (
		<div className={SURFACE_CLASS_NAME}>
			<InfoHeader
				locale={locale}
				titleDefault={document.titleDefault}
				titleKey={document.titleKey}
			/>
			<article className="mx-auto max-w-prose space-y-8" lang={language}>
				{document.status === "draft" && (
					<Alert>
						<IconAlertTriangle aria-hidden="true" />
						<AlertTitle>{notice.title}</AlertTitle>
						<AlertDescription>{notice.text}</AlertDescription>
					</Alert>
				)}
				{document.text[language].map((section) => (
					<section className="space-y-2" key={section.heading}>
						<h2 className="text-balance font-semibold text-lg">{section.heading}</h2>
						{section.body.map((block) => (
							<LegalTextBlock
								block={block}
								key={typeof block === "string" ? block : block.list[0]}
							/>
						))}
					</section>
				))}
			</article>
		</div>
	);
}

function LegalTextBlock({ block }: { block: LegalBlock }) {
	if (typeof block === "string") {
		return (
			<p className="break-words text-sm leading-relaxed">
				<TextWithPlaceholders text={block} />
			</p>
		);
	}
	return (
		<ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed">
			{block.list.map((item) => (
				<li key={item}>
					<TextWithPlaceholders text={item} />
				</li>
			))}
		</ul>
	);
}

function TextWithPlaceholders({ text }: { text: string }) {
	return text.split(LEGAL_PLACEHOLDER).map((part) =>
		LEGAL_PLACEHOLDER.test(part) ? (
			<mark className="rounded bg-warning/20 px-1 text-foreground" key={part}>
				{part}
			</mark>
		) : (
			part
		),
	);
}
