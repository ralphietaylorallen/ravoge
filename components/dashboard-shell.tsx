import type { ReactNode } from "react";
import Link from "next/link";

import { logoutAction } from "@/app/auth/actions";
import { Logo } from "@/components/logo";
import { dashboardForRole, getActiveMembership, type AccountRole } from "@/lib/auth";
import { betaClientName } from "@/lib/access-selection";
import { DashboardNavigation } from "./dashboard-navigation";
import { ProfilePhoto } from "./profile-photo";
import { createClient } from "@/lib/supabase/server";
import { getProfileImageUrl } from "@/lib/profile-images";
import { VisualTheme } from "./visual-theme";

import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";

export async function DashboardShell({
  children,
  gymName,
  name,
  role,
  compact = false,
}: {
  children: ReactNode;
  gymName: string;
  name: string;
  role: AccountRole;
  compact?: boolean;
}) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const testName = user && role === "client" ? betaClientName(await getActiveMembership(user.id, supabase)) : null;
  const displayName = testName ?? name;
  const { data: profile } = user ? await supabase.from("profiles").select("avatar_path").eq("id", user.id).maybeSingle() : { data: null };
  const photo = testName ? null : await getProfileImageUrl(supabase, profile?.avatar_path);
  const { data: groupProgrammingAllowed } = role === "coach" ? await supabase.rpc("can_manage_group_programming") : { data: false };
  const navigation = role === "owner"
    ? [{ href: "/owner", label: "Overview" }, { href: "/owner/team", label: "Team" }, { href: "/owner/schedule", label: "Schedule" }, { href: "/owner/clients", label: "Clients" }, { href: "/owner/reports", label: "Reports" }, { href: "/owner/revenue", label: "Revenue" }, { href: "/owner/payroll", label: "Payroll" }, { href: "/owner/equipment", label: "Equipment" }, { href: "/owner/training-library", label: "Training library" }, { href: "/owner/apps", label: "Apps & access" }, { href: "/owner/demo", label: "Demo" }]
    : role === "coach"
      ? [{ href: "/coach", label: "Today" }, { href: "/coach/schedule", label: "Schedule" }, { href: "/coach/clients", label: "Clients" }, { href: "/coach/plan-workouts", label: "Plan Workouts" }, { href: "/coach/availability", label: "Availability" }, { href: "/coach/add-client", label: "Add Client" }, { href: "/coach/profile", label: "Profile" }]
      : [{ href: "/client", label: "My Day" }, { href: "/client/profile", label: "Profile" }, { href: "/client/workouts", label: "Workouts" }, { href: "/client/schedule", label: "Schedule" }];
  if (role === "owner" || role === "coach") navigation.splice(1,0,{href:`/${role}/workout-now`,label:"Workout Now"});
  if (role === "owner" || (role === "coach" && groupProgrammingAllowed === true)) navigation.push({ href: `/${role}/group-programming`, label: "Group Class Programming" });
  if (role === "owner") { navigation.splice(2,0,{href:"/owner/announcements",label:"Announcements"}); navigation.push({ href: "/owner/mindbody", label: "Mindbody Integration" }); }
  if (role === "coach") return <VisualTheme>
    <main className={workspace.coachShell} data-account-role="coach">
      <header className={workspace.coachTopBar}>
        <Link href="/coach" className={workspace.coachBrand} aria-label="Ravoge home">RAVOGE</Link>
        <DashboardNavigation items={navigation} role={role} accountActions={<>
          <div className={workspace.coachIdentity}><ProfilePhoto name={displayName} size="small" url={photo} />
            <span>{displayName}<small>{gymName}</small></span>
          </div>
          <Link href="/access">Switch view</Link>
          <form action={logoutAction}>
            <button type="submit">Log out</button>
          </form>
        </>} />
      </header>
      <div className={workspace.coachFrame}>
        {!compact && <section className={styles.hero}>
          <p className={styles.eyebrow}>{gymName}</p>
          <h1 className={styles.title}>Welcome, {displayName}.</h1>
        </section>}
        {children}
      </div>
    </main>
  </VisualTheme>;
  return (
    <VisualTheme><main className={styles.shell} data-account-role={role}>
      <aside className={styles.sidebar}>
        <Logo href={dashboardForRole(role)} />
        <DashboardNavigation items={navigation} role={role} />
        <div className={styles.identity}>
          <ProfilePhoto name={displayName} size="small" url={photo} />
          <span>{role}</span>
          <strong>{displayName}</strong>
          <small>{gymName}</small>
        </div>
      </aside>
      <div className={styles.frame}>
        <header className={styles.header}>
          <div><span className={styles.mobileBrand}><Logo href={dashboardForRole(role)} /></span><small>{testName ?? gymName}</small></div>
          <div className={styles.headerActions}>
            <span className={styles.role}>{role} access</span>
            {role !== "owner" && <Link className={styles.logout} href="/access">Switch view</Link>}
            <form action={logoutAction}>
              <button className={styles.logout} type="submit">Log out</button>
            </form>
          </div>
        </header>
        {!compact && <section className={styles.hero}>
          <p className={styles.eyebrow}>{gymName}</p>
          <h1 className={styles.title}>Welcome, {displayName}.</h1>
          <p className={styles.lede}>Secure training operations, built around coach judgment.</p>
        </section>}
        {compact && <div className={styles.operationTopSpace} />}
        {children}
      </div>
    </main></VisualTheme>
  );
}

export { styles as dashboardStyles };
