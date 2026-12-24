import { DEFAULT_LANGUAGE } from "../tolgee/catalog-config";

/**
 * No locale contains a dot, so a first segment with one can only be a file: `/foo.txt`,
 * `/foo.php/sign-in`. Next checks this rewrite after real files and static routes but before
 * `/[locale]`, so an unknown file gets the prerendered 404 without rendering a page or loading
 * its session and translations (#2394).
 *
 * The destination matches no route on purpose. `/_not-found` would answer with a year of
 * `s-maxage`, so a shared cache could hide a file added later.
 *
 * A dynamic route below a dotted segment, such as `/.well-known/[name]`, needs an exception here.
 */
export const UNKNOWN_FILE_REWRITE = {
	source: "/:file([^/]*\\.[^/]*)/:path*",
	destination: `/${DEFAULT_LANGUAGE}/_unknown-file`,
};
