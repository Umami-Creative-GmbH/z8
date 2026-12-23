import { LegalDocumentPage } from "@/components/legal/legal-document-page";
import { getLegalMetadata } from "@/lib/legal/documents";

export const metadata = getLegalMetadata("privacy");

export default function PrivacyPage({ params }: { params: Promise<{ locale: string }> }) {
	return <LegalDocumentPage document="privacy" params={params} />;
}
