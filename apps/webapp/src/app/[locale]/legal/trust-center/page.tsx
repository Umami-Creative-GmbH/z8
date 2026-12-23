import { LegalDocumentPage } from "@/components/legal/legal-document-page";
import { getLegalMetadata } from "@/lib/legal/documents";

export const metadata = getLegalMetadata("trust-center");

export default function TrustCenterPage({ params }: { params: Promise<{ locale: string }> }) {
	return <LegalDocumentPage document="trust-center" params={params} />;
}
