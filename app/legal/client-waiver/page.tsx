import type { Metadata } from "next";

import { AuthEntryShell } from "@/components/auth-entry-shell";
import { ClientWaiverText } from "@/components/client-agreements";
import { CLIENT_AGREEMENTS_VERSION } from "@/lib/client-agreements";
import styles from "@/components/auth-entry.module.css";

export const metadata: Metadata = { title: "Workout Waiver and Release of Liability | Ravoge" };

export default function ClientWaiverPage() {
  return <AuthEntryShell audience="client">
    <article className={styles.agreementDocument}>
      <h1>Workout Waiver and Release of Liability</h1>
      <p>Version {CLIENT_AGREEMENTS_VERSION}</p>
      <ClientWaiverText />
    </article>
  </AuthEntryShell>;
}
