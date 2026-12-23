import { LegalDocumentPage } from "@/components/legal/legal-document-page";
import { getLegalMetadata } from "@/lib/legal/documents";

export const metadata = getLegalMetadata("imprint");

export default function ImprintPage({ params }: { params: Promise<{ locale: string }> }) {
	return <LegalDocumentPage document="imprint" params={params} />;
}
