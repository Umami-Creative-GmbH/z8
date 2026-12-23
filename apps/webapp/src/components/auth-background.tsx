import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { classifyDomainHost } from "@/lib/domain";
import {
	getRequestDomainConfig,
	getRequestPlatformDomainConfig,
} from "@/lib/domain/request-domain-config";
import { AuthBackgroundImage, UploadedAuthBackgroundImage } from "./auth-background-image";
import { selectRandomAuthBackgroundImage } from "./auth-background-images";

export function AuthBackground() {
	return (
		// The static shell is shared by all hosts: previewing a bundled image here would flash
		// before an organization's own image. The page's theme background shows instead.
		<Suspense fallback={null}>
			<SelectedAuthBackground />
		</Suspense>
	);
}

async function SelectedAuthBackground() {
	// Keep selection request-specific without making the main domain wait for any lookup.
	await connection();
	const uploadedImageUrl = await getUploadedBackgroundUrl((await headers()).get("host"));
	return uploadedImageUrl ? (
		<UploadedAuthBackgroundImage url={uploadedImageUrl} />
	) : (
		<AuthBackgroundImage initialImage={selectRandomAuthBackgroundImage()} />
	);
}

async function getUploadedBackgroundUrl(host: string | null): Promise<string | null> {
	const classification = classifyDomainHost(host);
	if (classification?.type === "platformOrganization") {
		const config = await getRequestPlatformDomainConfig(host ?? "");
		return config?.branding?.backgroundImageUrl ?? null;
	}
	if (classification?.type === "customDomain") {
		const config = await getRequestDomainConfig(classification.hostname);
		return config?.branding?.backgroundImageUrl ?? null;
	}
	return null;
}
