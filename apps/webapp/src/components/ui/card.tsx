import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * The two columns of a split card. The header is the first column and spans all
 * rows; everything else stacks in the second, so a form may wrap the content and
 * footer. The last row absorbs a header taller than the fields, which keeps the
 * footer directly below them. Margins replace the row gap because empty rows
 * would otherwise still add one. The children keep the 56rem limit while stacked.
 * The header is as tall as the card, so its own rows are packed at the top. Its
 * title wraps in the narrow column and needs a line height above the default 1.
 * An icon in it keeps its size and stays on the first line.
 * A `CardAction` moves below the help text, because the header column is too
 * narrow to hold both beside each other. So is a stacked card on a phone.
 */
const SPLIT_LAYOUT = [
	"*:max-w-4xl",
	"@5xl/main:grid @5xl/main:grid-cols-[20rem_minmax(0,56rem)] @5xl/main:grid-rows-[auto_auto_auto_1fr] @5xl/main:gap-0",
	"@5xl/main:*:col-start-2 @5xl/main:*:data-[slot=card-header]:col-start-1 @5xl/main:*:data-[slot=card-header]:row-span-full",
	"@5xl/main:[&>[data-slot=card-header]~*~*]:mt-6",
	"@5xl/main:*:data-[slot=card-header]:grid-cols-1! @5xl/main:*:data-[slot=card-header]:content-start",
	"@5xl/main:[&>[data-slot=card-header]_[data-slot=card-title]]:leading-snug",
	"@5xl/main:[&>[data-slot=card-header]_[data-slot=card-title]]:items-start [&>[data-slot=card-header]_[data-slot=card-title]>svg]:shrink-0",
	"@5xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:col-start-1 @5xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:row-span-1 @5xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:row-start-auto @5xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:mt-2 @5xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:justify-self-start",
	"@max-xl/main:*:data-[slot=card-header]:grid-cols-1!",
	"@max-xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:col-start-1 @max-xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:row-span-1 @max-xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:row-start-auto @max-xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:mt-2 @max-xl/main:[&>[data-slot=card-header]_[data-slot=card-action]]:justify-self-start",
];

type CardLayout = "default" | "split";

/**
 * `layout="split"` puts the title and help text beside the content and footer
 * when the page's main container has room, and stacks them otherwise. Use it on
 * a full-width card, with `CardHeader` as the first child. See
 * docs/refs/ux-language.md for what belongs in one.
 */
function Card({
	className,
	layout = "default",
	...props
}: React.ComponentProps<"div"> & { layout?: CardLayout }) {
	const isSplit = layout === "split";
	return (
		<div
			className={cn(
				"flex min-w-0 flex-col gap-6 rounded-xl border bg-card py-6 text-card-foreground shadow-sm",
				isSplit && SPLIT_LAYOUT,
				className,
			)}
			data-layout={isSplit ? "split" : undefined}
			data-slot="card"
			{...props}
		/>
	);
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn(
				"@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto] [.border-b]:pb-6",
				className,
			)}
			data-slot="card-header"
			{...props}
		/>
	);
}

/**
 * A card's title. Pass `as="h2"` (or h3/h4) when the card is a page section, so
 * the title joins the document outline under the page h1. Defaults to a div.
 */
function CardTitle({
	as: Element = "div",
	className,
	...props
}: Omit<React.ComponentProps<"div">, "ref"> & {
	as?: "div" | "h2" | "h3" | "h4";
}) {
	return (
		<Element
			className={cn("min-w-0 break-words font-semibold leading-none", className)}
			data-slot="card-title"
			{...props}
		/>
	);
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn("text-muted-foreground text-sm", className)}
			data-slot="card-description"
			{...props}
		/>
	);
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)}
			data-slot="card-action"
			{...props}
		/>
	);
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
	return <div className={cn("min-w-0 px-6", className)} data-slot="card-content" {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			className={cn("flex items-center px-6 [.border-t]:pt-6", className)}
			data-slot="card-footer"
			{...props}
		/>
	);
}

export type { CardLayout };
export { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle };
