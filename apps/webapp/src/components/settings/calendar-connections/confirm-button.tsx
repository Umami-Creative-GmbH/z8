"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { keepAlertDialogOpen } from "@/components/settings/confirm-action-utils";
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
import { Button } from "@/components/ui/button";

/** A button that asks first and keeps the question open while the action runs. */
export function ConfirmButton({
	label,
	accessibleLabel,
	title,
	description,
	disabled,
	onConfirm,
}: {
	label: string;
	/** Names the record when several rows have the same button. */
	accessibleLabel?: string;
	title: string;
	description: string;
	disabled?: boolean;
	onConfirm: () => Promise<void>;
}) {
	const { t } = useTranslate();
	const [open, setOpen] = useState(false);
	const [pending, setPending] = useState(false);

	const confirm = async () => {
		setPending(true);
		await onConfirm();
		setPending(false);
		setOpen(false);
	};

	return (
		<>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={disabled}
				aria-label={accessibleLabel}
				onClick={() => setOpen(true)}
			>
				{label}
			</Button>
			<AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{title}</AlertDialogTitle>
						<AlertDialogDescription>{description}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={pending}>{t("common.cancel", "Cancel")}</AlertDialogCancel>
						<AlertDialogAction
							disabled={pending}
							onClick={(event) => {
								keepAlertDialogOpen(event);
								void confirm();
							}}
						>
							{pending ? <IconLoader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
							{label}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
