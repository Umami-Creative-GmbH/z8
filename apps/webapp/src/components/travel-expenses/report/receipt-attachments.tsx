"use client";

import {
	IconAlertTriangle,
	IconCamera,
	IconFileTypePdf,
	IconLoader2,
	IconPaperclip,
	IconTrash,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useEffect, useRef, useState } from "react";
import { removeReportReceiptAction } from "@/app/[locale]/(app)/travel-expenses/report-actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useTravelExpenseFileUpload } from "@/hooks/use-travel-expense-file-upload";
import {
	ALLOWED_TRAVEL_EXPENSE_MIME_TYPES,
	isAllowedTravelExpenseMime,
	isTravelExpenseImageMime,
} from "@/lib/travel-expenses/attachment-validation";
import type { ReportReceiptView } from "@/lib/travel-expenses/report-store";

const DEFAULT_MAX_RECEIPT_SIZE = 10 * 1024 * 1024;

type Translate = ReturnType<typeof useTranslate>["t"];

/** A refused receipt upload; the status says why, the server message is not shown. */
class ReceiptUploadError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

async function processReportReceipt(input: {
	reportId: string;
	itemId: string;
	tusFileKey: string;
	fileName: string | undefined;
}): Promise<ReportReceiptView> {
	const response = await fetch("/api/upload/travel-expense/report-receipt", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	if (!response.ok) {
		const failure = await response.json().catch(() => ({}));
		throw new ReceiptUploadError(
			typeof failure.error === "string" ? failure.error : "Upload failed",
			response.status,
		);
	}
	const body = await response.json();
	return body.receipt as ReportReceiptView;
}

function unsupportedTypeMessage(t: Translate) {
	return t(
		"travelExpenses.report.receipts.errors.unsupportedType",
		"Attach a PDF or an image (JPEG, PNG, WebP, GIF, BMP or TIFF).",
	);
}

function tooLargeMessage(t: Translate, maxFileSize: number) {
	return t(
		"travelExpenses.report.receipts.errors.tooLarge",
		"The file is too large. Attach a file of at most {size} MB.",
		{ size: Math.floor(maxFileSize / (1024 * 1024)) },
	);
}

/** Why an upload failed, in the user's language rather than the server's wording. */
function uploadFailureMessage(t: Translate, error: Error, maxFileSize: number) {
	const status = error instanceof ReceiptUploadError ? error.status : null;
	switch (status) {
		case 400:
			return unsupportedTypeMessage(t);
		case 413:
			return tooLargeMessage(t, maxFileSize);
		case 409:
			return t(
				"travelExpenses.report.receipts.errors.locked",
				"This expense can no longer be edited.",
			);
		default:
			return t("travelExpenses.report.receipts.errors.retry", "Please try again.");
	}
}

const RECEIPT_QUERY = { open: "", download: "?download=1", thumb: "?variant=thumb" } as const;

/** The original to open or download, or the small preview a tile shows (#690). */
function receiptHref(
	reportId: string,
	receiptId: string,
	purpose: keyof typeof RECEIPT_QUERY = "open",
) {
	return `/api/travel-expenses/reports/${encodeURIComponent(reportId)}/receipts/${encodeURIComponent(receiptId)}${RECEIPT_QUERY[purpose]}`;
}

/**
 * Receipt files of one report item: phone camera capture or file choice,
 * upload progress, previews and removal. Failures stay visible until the
 * next attempt.
 */
export function ReceiptAttachments({
	reportId,
	itemId,
	receipts,
	onChanged,
	onBusyChange,
	maxFileSize = DEFAULT_MAX_RECEIPT_SIZE,
}: {
	reportId: string;
	itemId: string;
	receipts: ReportReceiptView[];
	/** Called after a receipt was attached or removed, to reload the item. */
	onChanged: () => void | Promise<void>;
	/** Reports whether a receipt is uploading, e.g. to warn before leaving. */
	onBusyChange?: (busy: boolean) => void;
	maxFileSize?: number;
}) {
	const { t } = useTranslate();
	const cameraInput = useRef<HTMLInputElement>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const [error, setError] = useState<string | null>(null);
	const [removingId, setRemovingId] = useState<string | null>(null);

	const upload = useTravelExpenseFileUpload({
		process: ({ tusFileKey, fileName }) =>
			processReportReceipt({ reportId, itemId, tusFileKey, fileName }),
		maxFileSize,
		onSuccess: () => {
			void onChanged();
		},
		onError: (uploadError) => {
			setError(uploadFailureMessage(t, uploadError, maxFileSize));
		},
	});
	useEffect(() => {
		// Busy comes from Uppy events inside the upload hook; lifting it would move the uploader.
		// react-doctor-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent
		onBusyChange?.(upload.isUploading);
	}, [onBusyChange, upload.isUploading]);

	function chooseFile(event: React.ChangeEvent<HTMLInputElement>) {
		const file = event.target.files?.[0];
		// Allows choosing the same file again after a failure.
		event.target.value = "";
		if (!file) return;
		// Checked here too, so the uploader's own English restriction messages never show.
		if (file.size > maxFileSize) {
			setError(tooLargeMessage(t, maxFileSize));
			return;
		}
		if (file.type && !isAllowedTravelExpenseMime(file.type)) {
			setError(unsupportedTypeMessage(t));
			return;
		}
		setError(null);
		upload.addFile(file);
	}

	async function remove(receipt: ReportReceiptView) {
		setError(null);
		setRemovingId(receipt.id);
		// No `finally`: the React Compiler cannot compile try statements with one.
		try {
			const result = await removeReportReceiptAction({ reportId, itemId, receiptId: receipt.id });
			if (result.success) await onChanged();
			else setError(result.error);
		} catch {
			setError(
				t("travelExpenses.report.receipts.removeFailed", "The receipt could not be removed."),
			);
		}
		setRemovingId(null);
	}

	const busy = upload.isUploading;

	return (
		<section aria-labelledby={`${itemId}-receipts`} className="space-y-3">
			<div>
				<h3 id={`${itemId}-receipts`} className="text-base font-semibold">
					{t("travelExpenses.report.receipts.title", "Receipt")}
				</h3>
				<p className="text-sm text-muted-foreground">
					{t(
						"travelExpenses.report.receipts.description",
						"Take a photo or attach a PDF or image of the receipt.",
					)}
				</p>
			</div>

			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant="outline"
					disabled={busy}
					onClick={() => cameraInput.current?.click()}
				>
					<IconCamera aria-hidden="true" className="mr-2 size-4" />
					{t("travelExpenses.report.receipts.takePhoto", "Take photo")}
				</Button>
				<Button
					type="button"
					variant="outline"
					disabled={busy}
					onClick={() => fileInput.current?.click()}
				>
					<IconPaperclip aria-hidden="true" className="mr-2 size-4" />
					{t("travelExpenses.report.receipts.chooseFile", "Choose file")}
				</Button>
				<input
					ref={cameraInput}
					type="file"
					accept="image/*"
					capture="environment"
					className="sr-only"
					tabIndex={-1}
					aria-hidden="true"
					onChange={chooseFile}
				/>
				<input
					ref={fileInput}
					type="file"
					accept={ALLOWED_TRAVEL_EXPENSE_MIME_TYPES.join(",")}
					className="sr-only"
					tabIndex={-1}
					aria-hidden="true"
					data-testid="receipt-file-input"
					onChange={chooseFile}
				/>
			</div>

			{busy && (
				<div role="status" className="space-y-1">
					<p className="flex items-center gap-2 text-sm text-muted-foreground">
						<IconLoader2 aria-hidden="true" className="size-4 animate-spin" />
						{upload.isProcessing
							? t("travelExpenses.report.receipts.verifying", "Checking the receipt…")
							: t("travelExpenses.report.receipts.uploading", "Uploading receipt…")}
					</p>
					<Progress
						value={upload.progress}
						aria-label={t("travelExpenses.report.receipts.progress", "Upload progress")}
					/>
				</div>
			)}

			{error && (
				<Alert variant="destructive">
					<IconAlertTriangle aria-hidden="true" className="size-4" />
					<AlertDescription>
						<p>
							{t("travelExpenses.report.receipts.uploadFailed", "The receipt was not attached.")}{" "}
							{error}
						</p>
					</AlertDescription>
				</Alert>
			)}

			{receipts.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					{t("travelExpenses.report.receipts.none", "No receipt attached yet.")}
				</p>
			) : (
				<ul className="grid gap-3 @2xl/main:grid-cols-2">
					{receipts.map((receipt) => {
						const href = receiptHref(reportId, receipt.id);
						const isImage = isTravelExpenseImageMime(receipt.mimeType);
						return (
							<li key={receipt.id} className="flex gap-3 rounded-lg border p-3">
								<a
									href={href}
									target="_blank"
									rel="noopener noreferrer"
									className="shrink-0 rounded-md focus-visible:outline-2"
									aria-label={t(
										"travelExpenses.report.receipts.previewNamed",
										"Preview {fileName}",
										{
											fileName: receipt.fileName,
										},
									)}
								>
									{isImage ? (
										// oxlint-disable-next-line nextjs/no-img-element -- private, authenticated receipt preview
										<img
											src={receiptHref(reportId, receipt.id, "thumb")}
											alt=""
											loading="lazy"
											className="size-16 rounded-md object-cover"
										/>
									) : (
										<span className="flex size-16 items-center justify-center rounded-md bg-muted">
											<IconFileTypePdf aria-hidden="true" className="size-8" />
										</span>
									)}
								</a>
								<div className="min-w-0 flex-1 space-y-2">
									<p className="break-all text-sm font-medium">{receipt.fileName}</p>
									<div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
										<a
											className="rounded-sm text-primary underline underline-offset-4 hover:text-primary/80 focus-visible:outline-2"
											href={receiptHref(reportId, receipt.id, "download")}
											target="_blank"
											rel="noopener noreferrer"
											aria-label={t(
												"travelExpenses.report.receipts.downloadNamed",
												"Download {fileName}",
												{
													fileName: receipt.fileName,
												},
											)}
										>
											{t("travelExpenses.actions.download", "Download")}
										</a>
										<Button
											type="button"
											variant="link"
											size="sm"
											className="h-auto p-0 text-destructive"
											disabled={removingId !== null || busy}
											onClick={() => void remove(receipt)}
											aria-label={t(
												"travelExpenses.report.receipts.removeNamed",
												"Remove {fileName}",
												{
													fileName: receipt.fileName,
												},
											)}
										>
											{removingId === receipt.id ? (
												<IconLoader2 aria-hidden="true" className="mr-1 size-4 animate-spin" />
											) : (
												<IconTrash aria-hidden="true" className="mr-1 size-4" />
											)}
											{t("travelExpenses.report.receipts.remove", "Remove")}
										</Button>
									</div>
								</div>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
