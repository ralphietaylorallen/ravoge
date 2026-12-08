import { redirect } from "next/navigation";

import { completeIdentitySetupAction, logoutAction } from "@/app/auth/actions";
import { ClientAgreementFields } from "@/components/client-agreements";
import { AuthEntryShell } from "@/components/auth-entry-shell";
import { dashboardForRole, getAccountType, getActiveMembership, getClientAgreementStatus, getVerifiedUser, onboardingForRole } from "@/lib/auth";

import styles from "@/components/auth-entry.module.css";

export default async function IdentitySetupPage({ searchParams }: { searchParams: Promise<{ status?: string; welcome?: string }> }) {
  const { status, welcome } = await searchParams;
  const { supabase, userId } = await getVerifiedUser();
  if (!userId) redirect("/login");
  const membership = await getActiveMembership(userId, supabase);
  if (membership && membership.role !== "client") redirect(dashboardForRole(membership.role));
  const accountType = membership?.role ?? await getAccountType(userId, supabase);
  if (accountType === "coach") redirect(onboardingForRole("coach"));
  if (accountType === "owner") redirect("/signup/owner/recover");
  const agreementStatus = accountType === "client" ? await getClientAgreementStatus(supabase) : null;
  if (agreementStatus === "accepted") {
    redirect(membership ? (welcome === "1" ? "/client/welcome" : dashboardForRole("client")) : onboardingForRole("client"));
  }
  if (!accountType) {
    const { data: pendingOwner } = await supabase.rpc("has_pending_owner_signup");
    if (pendingOwner) redirect("/signup/owner/recover");
  }
  const signingOnly = accountType === "client" || status === "agreements-required" || status === "agreement-save-failed";

  return (
    <AuthEntryShell audience={signingOnly ? "client" : undefined}>
      <h1 className={styles.roleHeading}>{signingOnly ? "Review and sign" : "Choose your profile"}</h1>
      <p className={styles.lede}>{signingOnly
        ? "Sign the Workout Waiver and accept the Client Privacy Notice to continue to Ravoge."
        : "A secure invitation is required to join a gym."}</p>
      {status === "agreement-save-failed" && <p className={styles.formNotice} role="alert">The agreements could not be saved. Please try again.</p>}
      {agreementStatus === "unavailable" && status !== "agreement-save-failed" && <p className={styles.formNotice} role="alert">Ravoge could not check your previous acceptance. Reload the page to retry.</p>}
      <div className={styles.identityActions}>
        {!signingOnly && <form action={completeIdentitySetupAction.bind(null, "coach")}>
          <button className={styles.primaryAction} type="submit">Continue as Coach <span aria-hidden="true">→</span></button>
        </form>}
        <form className={styles.form} action={completeIdentitySetupAction.bind(null, "client")}>
          {welcome === "1" && <input name="welcome" type="hidden" value="1" />}
          <ClientAgreementFields showWaiver={signingOnly} />
          <button className={styles.primaryAction} type="submit">{signingOnly ? "Sign and continue" : "Continue as Client"} <span aria-hidden="true">→</span></button>
        </form>
      </div>
      {signingOnly && <form action={logoutAction}><button className={styles.backAction} type="submit">Log out</button></form>}
    </AuthEntryShell>
  );
}
