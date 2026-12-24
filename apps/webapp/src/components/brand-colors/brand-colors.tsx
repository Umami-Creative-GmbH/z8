import { type BrandColors as BrandColorValues, brandStylesheet } from "@/lib/domain/brand-colors";
import { BrandColorStyle } from "./brand-color-style";

/** Colors the page from branding that is already loaded; renders nothing without a usable color. */
export function BrandColors({ branding }: { branding: BrandColorValues | null | undefined }) {
	const css = brandStylesheet(branding);
	return css ? <BrandColorStyle css={css} /> : null;
}
