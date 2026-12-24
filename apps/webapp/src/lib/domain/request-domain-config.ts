import "server-only";
import { cache } from "react";
import { getDomainConfig, getPlatformDomainConfig } from "@/lib/domain";

// The auth background and the auth content stream separately but need the same configuration.
export const getRequestDomainConfig = cache(getDomainConfig);
export const getRequestPlatformDomainConfig = cache(getPlatformDomainConfig);
