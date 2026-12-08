import type { Metadata } from "next";

import { AuthEntryShell } from "@/components/auth-entry-shell";
import { ClientPrivacyText } from "@/components/client-agreements";
import { CLIENT_AGREEMENTS_VERSION } from "@/lib/client-agreements";
import styles from "@/components/auth-entry.module.css";

export const metadata: Metadata = { title: "Client Privacy Notice | Ravoge" };

export default function ClientPrivacyPage() {
  return <AuthEntryShell audience="client">
    <article className={styles.agreementDocument}>
      <h1>Client Privacy Notice</h1>
      <p>Version {CLIENT_AGREEMENTS_VERSION}</p>
      <ClientPrivacyText />
    </article>
  </AuthEntryShell>;
}
