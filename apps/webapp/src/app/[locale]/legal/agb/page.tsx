import { LegalDocumentPage } from "@/components/legal/legal-document-page";
import { getLegalMetadata } from "@/lib/legal/documents";

export const metadata = getLegalMetadata("agb");

export default function AgbPage({ params }: { params: Promise<{ locale: string }> }) {
	return <LegalDocumentPage document="agb" params={params} />;
}
