/** Picking the review inbox's items by what they show. Client-safe: no server imports. */
import type { StatutoryReviewInboxItem } from "./review-inbox";
import type { StatutoryReviewDetail } from "./review-list";

/** An inbox item presented with one type of detail. */
export type StatutoryReviewItemWith<Type extends StatutoryReviewDetail["type"]> = Omit<
	StatutoryReviewInboxItem,
	"detail"
> & { readonly detail: Extract<StatutoryReviewDetail, { readonly type: Type }> };

/** The items presented with one of `types`, in their order. */
export function reviewItemsWith<Type extends StatutoryReviewDetail["type"]>(
	items: readonly StatutoryReviewInboxItem[],
	...types: readonly Type[]
): StatutoryReviewItemWith<Type>[] {
	const selected = new Set<StatutoryReviewDetail["type"]>(types);
	return items.filter((item): item is StatutoryReviewItemWith<Type> & StatutoryReviewInboxItem =>
		selected.has(item.detail.type),
	);
}
