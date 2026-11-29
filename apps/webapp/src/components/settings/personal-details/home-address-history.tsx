"use client";

import { useTolgee, useTranslate } from "@tolgee/react";
import type {
	HomeAddressView,
	PersonalDetailsHistory,
} from "@/lib/organization/personal-details/types";
import { formatCountry } from "@/lib/travel-expenses/country-name";
import { PersonalDetailsHistoryList, useFormatDay } from "./history-list";

/** A country's name in the viewer's language. */
export function useCountryName() {
	const tolgee = useTolgee(["language"]);
	const locale = tolgee.getLanguage() ?? "en";
	return (code: string) => formatCountry(locale, code);
}

/** An address in one line: street, additional line, postal code and city, country. */
export function useAddressLine() {
	const countryName = useCountryName();
	return (address: HomeAddressView) =>
		[
			address.street,
			address.additionalLine,
			`${address.postalCode} ${address.city}`,
			countryName(address.country),
		]
			.filter((line): line is string => line !== null)
			.join(", ");
}

/** The home address in force (#2108), as it would be written on an envelope, with its country. */
export function CurrentHomeAddress({
	homeAddress,
}: {
	homeAddress: PersonalDetailsHistory<HomeAddressView>;
}) {
	const { t } = useTranslate();
	const formatDay = useFormatDay();
	const countryName = useCountryName();
	const current = homeAddress.current;
	if (!current?.value) {
		return (
			<p className="text-sm text-muted-foreground">
				{t("settings.personalDetails.homeAddress.none", "No home address on file.")}
			</p>
		);
	}
	const address = current.value;
	return (
		<dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
			<div className="min-w-0">
				<dt className="text-muted-foreground">
					{t("settings.personalDetails.homeAddress.address", "Address")}
				</dt>
				<dd className="break-words font-medium">
					{address.street ? <span className="block">{address.street}</span> : null}
					{address.additionalLine ? <span className="block">{address.additionalLine}</span> : null}
					<span className="block">{`${address.postalCode} ${address.city}`}</span>
				</dd>
			</div>
			<div className="min-w-0">
				<dt className="text-muted-foreground">
					{t("settings.personalDetails.homeAddress.country", "Country")}
				</dt>
				<dd className="font-medium">{countryName(address.country)}</dd>
			</div>
			<div className="min-w-0">
				<dt className="text-muted-foreground">
					{t("settings.personalDetails.validFrom", "Valid from")}
				</dt>
				<dd className="font-medium tabular-nums">{formatDay(current.validFrom)}</dd>
			</div>
		</dl>
	);
}

/** Every home address entry, latest valid-from first, each in one line. */
export function HomeAddressHistoryList({
	homeAddress,
	on,
}: {
	homeAddress: PersonalDetailsHistory<HomeAddressView>;
	on: string;
}) {
	const addressLine = useAddressLine();
	return (
		<PersonalDetailsHistoryList
			history={homeAddress}
			on={on}
			describe={(value) => addressLine(value)}
		/>
	);
}
