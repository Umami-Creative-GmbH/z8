"use client";

import { useTranslate } from "@tolgee/react";
import type { ComponentProps } from "react";
import { NavMain } from "./nav-main";

export function NavTeam(props: Omit<ComponentProps<typeof NavMain>, "label">) {
	const { t } = useTranslate();
	return <NavMain {...props} label={t("nav.team", "Team")} />;
}
