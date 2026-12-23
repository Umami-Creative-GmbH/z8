/**
 * Where Umami Creative hosts Z8. Only defaults, fallbacks and links to the
 * hosted service use these; an installation's own hosts come from its settings
 * (`PLATFORM_DOMAIN`, `MAIN_DOMAIN`, `APP_URL`).
 */
export const HOSTED_DOMAIN = "time.offdot.eu";
export const HOSTED_APP_URL = `https://${HOSTED_DOMAIN}`;
export const HOSTED_DOCS_URL = `https://docs.${HOSTED_DOMAIN}/docs`;

/**
 * The zone Z8 was hosted on before #2357. Its names were sign-in hosts, so no
 * customer may register one as their own domain.
 */
export const RETIRED_HOSTED_ZONE = "z8-time.app";
