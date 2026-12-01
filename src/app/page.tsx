import { AuditWorkspace } from "@/components/AuditWorkspace";
import { getDefaultEnvProviderInfo } from "@/llm/defaultConfig";

export const dynamic = "force-dynamic";

export default function Home() {
  const defaultEnvProvider = getDefaultEnvProviderInfo();
  return <AuditWorkspace initialDefaultEnvProvider={defaultEnvProvider} />;
}
