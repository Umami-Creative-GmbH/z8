"use client";

import { IconChevronRight, IconSearch } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useDeferredValue, useState } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item";
import type { SevereDisabilityPickerEmployee } from "@/lib/absences/severe-disability/picker";
import { Link } from "@/navigation";

/**
 * The employees a holder of the severe disability permission picks from (#2160). Each opens the
 * employee's severe disability card; the list itself names people only.
 */
export function SevereDisabilityPicker({
	employees,
}: {
	employees: SevereDisabilityPickerEmployee[];
}) {
	const { t } = useTranslate();
	const [query, setQuery] = useState("");
	const deferredQuery = useDeferredValue(query);
	const needle = deferredQuery.trim().toLocaleLowerCase();
	const shown = needle
		? employees.filter(
				(entry) =>
					entry.name.toLocaleLowerCase().includes(needle) ||
					(entry.employeeNumber?.toLocaleLowerCase().includes(needle) ?? false) ||
					(entry.shortId?.toLocaleLowerCase().includes(needle) ?? false),
			)
		: employees;
	const searchLabel = t("settings.vacation.severeDisability.picker.search", "Search employees");

	if (employees.length === 0) {
		return (
			<Empty>
				<EmptyDescription>
					{t(
						"settings.vacation.severeDisability.picker.noEmployees",
						"There are no employees in this organization yet.",
					)}
				</EmptyDescription>
			</Empty>
		);
	}

	return (
		<Card layout="split">
			<CardHeader>
				<div className="relative max-w-sm">
					<IconSearch
						aria-hidden="true"
						className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						aria-label={searchLabel}
						className="pl-9"
						onChange={(event) => setQuery(event.target.value)}
						placeholder={searchLabel}
						type="search"
						value={query}
					/>
				</div>
			</CardHeader>
			<CardContent>
				{shown.length === 0 ? (
					<p className="text-sm text-muted-foreground" role="status">
						{t(
							"settings.vacation.severeDisability.picker.noMatches",
							"No employees match your search.",
						)}
					</p>
				) : (
					<ItemGroup className="divide-y rounded-md border">
						{shown.map((entry) => (
							<Item key={entry.employeeId} className="p-0" size="sm">
								<Link
									className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
									href={`/settings/vacation/employees/${entry.employeeId}`}
								>
									<ItemContent className="min-w-0">
										<ItemTitle className="truncate">
											{entry.name ||
												t("settings.vacation.severeDisability.picker.unnamed", "Unnamed employee")}
										</ItemTitle>
										{entry.employeeNumber ? (
											<ItemDescription>
												{t(
													"settings.vacation.severeDisability.picker.employeeNumber",
													"No. {number}",
													{
														number: entry.employeeNumber,
													},
												)}
											</ItemDescription>
										) : entry.shortId ? (
											<ItemDescription>
												{t("settings.vacation.severeDisability.picker.shortId", "ID {id}", {
													id: entry.shortId,
												})}
											</ItemDescription>
										) : null}
									</ItemContent>
									<IconChevronRight
										aria-hidden="true"
										className="size-4 shrink-0 text-muted-foreground"
									/>
								</Link>
							</Item>
						))}
					</ItemGroup>
				)}
			</CardContent>
		</Card>
	);
}
