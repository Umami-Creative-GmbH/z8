import type { StaticImageData } from "next/image";
import Image from "next/image";
import { preload } from "react-dom";

type AuthBackgroundImageProps = {
	initialImage: StaticImageData;
};

export function AuthBackgroundImage({ initialImage }: AuthBackgroundImageProps) {
	return (
		<Image
			alt=""
			className="absolute inset-0 size-full object-cover"
			fill
			placeholder="blur"
			preload
			sizes={`(min-aspect-ratio: ${initialImage.width}/${initialImage.height}) 100vw, ${Math.ceil((initialImage.width / initialImage.height) * 100)}vh`}
			src={initialImage}
		/>
	);
}

/**
 * An organization's uploaded image, requested directly from storage: its host is runtime
 * configuration, so the image optimizer cannot allow it. A CSS background shows nothing when
 * the file cannot be loaded, which leaves the page's theme background visible.
 */
export function UploadedAuthBackgroundImage({ url }: { url: string }) {
	preload(url, { as: "image", fetchPriority: "high" });
	return (
		<div
			aria-hidden="true"
			className="pointer-events-none absolute inset-0 bg-cover bg-center"
			style={{ backgroundImage: `url(${JSON.stringify(url)})` }}
		/>
	);
}
