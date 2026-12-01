import type { Metadata } from "next";
import { AuditWorkspace } from "@/components/AuditWorkspace";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return {
    title: `Audit ${id.slice(0, 8)}`,
    alternates: {
      canonical: `/${id}`,
    },
    robots: {
      index: false,
      follow: false,
    },
  };
}

export default async function AuditDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AuditWorkspace initialAuditId={id} />;
}
