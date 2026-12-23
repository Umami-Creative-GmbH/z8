import { LegalDocumentPage } from "@/components/legal/legal-document-page";
import { getLegalMetadata } from "@/lib/legal/documents";

export const metadata = getLegalMetadata("terms");

export default function TermsPage({ params }: { params: Promise<{ locale: string }> }) {
	return <LegalDocumentPage document="terms" params={params} />;
}
