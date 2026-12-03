"use client";

import { IconLoader2 } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { generateAvatarDataUri, getInitials } from "@/lib/avatar";
import { isEmployeeIdShaped } from "@/lib/avatar/avatar-directory";
import { useAvatarIdentity } from "@/lib/avatar/use-avatar-identity";
import { cn } from "@/lib/utils";

const sizeConfig = {
	xs: { class: "size-6", pixels: 24, spinner: "size-3", badge: "size-2" },
	sm: { class: "size-8", pixels: 32, spinner: "size-3", badge: "size-2.5" },
	md: { class: "size-10", pixels: 40, spinner: "size-4", badge: "size-3" },
	lg: { class: "size-16", pixels: 64, spinner: "size-5", badge: "size-4" },
	xl: { class: "size-24", pixels: 96, spinner: "size-6", badge: "size-5" },
} as const;

const shapeConfig = {
	circle: "rounded-full",
	rounded: "rounded-lg",
} as const;

export type UserAvatarSize = keyof typeof sizeConfig;
export type UserAvatarShape = keyof typeof shapeConfig;
/** `on-break`: clocked in with a break in progress (#861). */
export type EmployeeClockStatus = "clocked-in" | "on-break" | "clocked-out" | "unknown";

function getClockStatusBadge(
	clockStatus: EmployeeClockStatus | undefined,
	t: ReturnType<typeof useTranslate>["t"],
) {
	if (clockStatus === "clocked-in") {
		return {
			label: t("presence.clockedIn", "Clocked in"),
			className: "bg-emerald-500",
		};
	}

	if (clockStatus === "on-break") {
		return {
			label: t("presence.onBreak", "On break"),
			className: "bg-amber-500",
		};
	}

	if (clockStatus === "clocked-out") {
		return {
			label: t("presence.clockedOut", "Clocked out"),
			className: "bg-red-500",
		};
	}

	return null;
}

export interface UserAvatarProps {
	/**
	 * The person's uploaded picture, when the view already loaded it. Optional:
	 * without one the avatar looks the person up by `seed`.
	 */
	image?: string | null;
	/**
	 * Who the avatar shows: the person's user id or their employee id. Both
	 * resolve to the same picture and the same generated fallback.
	 */
	seed: string;
	/** User's display name for alt text */
	name?: string | null;
	/** Predefined size variant */
	size?: UserAvatarSize;
	/** Shape variant */
	shape?: UserAvatarShape;
	/** Additional classes for Avatar root */
	className?: string;
	/** Border styling (for stacked avatars) */
	bordered?: boolean;
	/** Employee clock status indicator */
	clockStatus?: EmployeeClockStatus;
	/** Whether to render a known employee clock status indicator */
	showClockStatus?: boolean;
}

/**
 * The one avatar of a person, and the one rule for what it shows:
 *
 * 1. The picture the view passed, while it loads.
 * 2. Else the person's uploaded picture from the organization's avatar
 *    directory, looked up by `seed`. Views that loaded no picture, or a stale
 *    one, show the same picture as every other view.
 * 3. Else their generated DiceBear avatar, seeded by their user id whichever id
 *    the view passed, so it is the same face everywhere.
 * 4. A spinner while any of these loads, then initials if nothing can be drawn.
 *
 * Outside the app shell there is no directory, and the avatar shows the passed
 * picture or the generated avatar of `seed`.
 */
export function UserAvatar({
	image,
	seed,
	name,
	size = "sm",
	shape = "circle",
	className,
	bordered = false,
	clockStatus,
	showClockStatus = true,
}: UserAvatarProps) {
	const { t } = useTranslate();
	const [brokenSources, setBrokenSources] = useState<readonly string[]>([]);
	const [settledSrc, setSettledSrc] = useState<string | null>(null);
	const { class: sizeClass, pixels, spinner: spinnerClass, badge: badgeClass } = sizeConfig[size];
	const shapeClass = shapeConfig[shape];
	const clockStatusBadge = showClockStatus ? getClockStatusBadge(clockStatus, t) : null;

	const passedImage = image && !brokenSources.includes(image) ? image : null;
	const { identity, isResolving } = useAvatarIdentity(seed, passedImage === null);
	const directoryImage =
		identity?.image && !brokenSources.includes(identity.image) ? identity.image : null;
	const picture = passedImage ?? directoryImage;

	// A user id already seeds the person's generated face, so it is drawn at
	// once. An employee id waits for the lookup: its own face would turn into
	// another one a moment later.
	const generatedSeed = identity?.userId ?? (isResolving && isEmployeeIdShaped(seed) ? null : seed);
	// Using 2x pixels for retina displays.
	const src =
		picture ??
		(generatedSeed === null
			? null
			: generateAvatarDataUri({ seed: generatedSeed, size: pixels * 2 }));
	const isLoading = src === null || settledSrc !== src;

	const initials = getInitials(name);
	const alt = name || t("common:userAvatar.alt", "User avatar");

	const handleLoadingStatusChange = (status: "idle" | "loading" | "loaded" | "error") => {
		if (src === null || status === "idle" || status === "loading") return;
		setSettledSrc(src);
		// A picture that does not load gives way to the next source.
		if (status === "error" && src === picture) {
			setBrokenSources((broken) => (broken.includes(src) ? broken : [...broken, src]));
		}
	};

	return (
		<span className="relative inline-flex shrink-0">
			<Avatar
				className={cn(sizeClass, shapeClass, bordered && "border-2 border-background", className)}
			>
				{src === null ? null : (
					<AvatarImage
						// A new picture starts a new load, so its outcome is always reported.
						key={picture ?? "generated"}
						src={src}
						alt={alt}
						onLoadingStatusChange={handleLoadingStatusChange}
					/>
				)}
				<AvatarFallback className={cn(shapeClass, "bg-muted")}>
					{isLoading ? (
						<IconLoader2 className={cn(spinnerClass, "animate-spin text-muted-foreground")} />
					) : (
						initials
					)}
				</AvatarFallback>
			</Avatar>
			{clockStatusBadge ? (
				<output
					aria-label={clockStatusBadge.label}
					className={cn(
						"absolute right-0 bottom-0 rounded-full border-2 border-background",
						badgeClass,
						clockStatusBadge.className,
					)}
				/>
			) : null}
		</span>
	);
}
