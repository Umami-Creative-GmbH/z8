"use client";

import { IconPencil, IconPhone, IconUrgent } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	type CardLayout,
	CardTitle,
} from "@/components/ui/card";
import type { EmergencyContactsView } from "@/lib/organization/emergency-contacts/types";
import { EmergencyContactsForm } from "./emergency-contacts-form";

/**
 * Emergency contacts and the private phone number (#2110), on the employee's
 * own settings and the employee page, shown only to viewers with a right to
 * them: the employee, org admins, the employee's managers and the team leads of
 * their teams. The employee and org admins change them here directly.
 */
export function EmergencyContactsCard({
	view,
	layout,
}: {
	view: EmergencyContactsView;
	/** The card's layout; pages on the standard width pass `split`. */
	layout?: CardLayout;
}) {
	const { t } = useTranslate();
	const router = useRouter();
	const [editing, setEditing] = useState(false);
	const [refreshing, startRefresh] = useTransition();
	const empty = view.emergencyContacts.length === 0 && view.privatePhoneNumber === null;

	return (
		<Card layout={layout}>
			<CardHeader>
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div className="space-y-1.5">
						<CardTitle className="flex items-center gap-2">
							<IconUrgent className="size-5 text-primary" aria-hidden="true" />
							{t("settings.emergencyContacts.title", "Emergency contacts")}
						</CardTitle>
						<CardDescription>
							{view.viewer.own
								? t(
										"settings.emergencyContacts.ownDescription",
										"Who to call if something happens to you at work, and how to reach you outside work channels. Your managers and team leads can see them.",
									)
								: t(
										"settings.emergencyContacts.description",
										"Who to call if something happens to this employee at work.",
									)}
						</CardDescription>
					</div>
					{view.viewer.mayChange && !editing ? (
						<Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
							<IconPencil className="size-4" aria-hidden="true" />
							{t("settings.emergencyContacts.change", "Change")}
						</Button>
					) : null}
				</div>
			</CardHeader>
			<CardContent className="@container space-y-4" aria-busy={refreshing}>
				{editing ? (
					<EmergencyContactsForm
						view={view}
						onCancel={() => setEditing(false)}
						onSaved={() => {
							setEditing(false);
							startRefresh(() => router.refresh());
						}}
					/>
				) : empty ? (
					<p className="text-sm text-muted-foreground">
						{view.viewer.own
							? t(
									"settings.emergencyContacts.ownEmpty",
									"You haven't given any emergency contacts yet.",
								)
							: t("settings.emergencyContacts.empty", "No emergency contacts on file.")}
					</p>
				) : (
					<>
						{view.emergencyContacts.length > 0 ? (
							<ul className="grid gap-3 @md:grid-cols-2">
								{view.emergencyContacts.map((contact) => (
									<li key={contact.id} className="rounded-md border p-3">
										<p className="font-medium break-words">{contact.name}</p>
										<p className="text-sm text-muted-foreground break-words">
											{contact.relationship}
										</p>
										<a
											href={`tel:${contact.phoneNumber.replace(/[^0-9+]/g, "")}`}
											className="mt-1 inline-flex items-center gap-1.5 text-sm tabular-nums underline-offset-4 hover:underline"
										>
											<IconPhone className="size-4" aria-hidden="true" />
											{contact.phoneNumber}
										</a>
									</li>
								))}
							</ul>
						) : (
							<p className="text-sm text-muted-foreground">
								{t("settings.emergencyContacts.noContacts", "No emergency contacts on file.")}
							</p>
						)}
						<dl className="text-sm">
							<dt className="text-muted-foreground">
								{t("settings.emergencyContacts.privatePhoneNumber", "Private phone number")}
							</dt>
							<dd className="tabular-nums">
								{view.privatePhoneNumber ?? (
									<span className="text-muted-foreground">
										{t("settings.emergencyContacts.noPrivatePhoneNumber", "None given")}
									</span>
								)}
							</dd>
						</dl>
					</>
				)}
			</CardContent>
		</Card>
	);
}
