import Link from "next/link";
import { isWorkoutCompletionScore, type SessionScore } from "@/lib/session-report";
import { SessionReportHistory } from "@/components/session-report-history";
import { ProfileDetailsForm, ProfilePhotoForm } from "@/components/profile-forms";
import { DashboardShell, dashboardStyles as styles } from "@/components/dashboard-shell";
import { requireRole } from "@/lib/auth";
import { betaClientName } from "@/lib/access-selection";
import { ProfilePhoto } from "@/components/profile-photo";
import { clientDayLabel, clientWorkoutTitle, displayIntakeGoal } from "@/lib/client-display";
import { getProfileImageUrl } from "@/lib/profile-images";
import { AnnouncementPreferences } from "@/components/announcement-preferences";

import { DEFAULT_ORGANIZATION_TIMEZONE, localDateInTimeZone } from "@/lib/timezone";
import ui from "../client-home.module.css";

export default async function ClientProfilePage() {
  const { membership, supabase, userId } = await requireRole("client");
  const [{ data: profile }, { data: organization }, { data: coaches }, intakeResult, sleep, legacySession, coachedSession, currentWorkout] = await Promise.all([
    supabase.from("profiles").select("full_name,preferred_name,bio,avatar_path").eq("id", userId).single(),
    supabase.from("organizations").select("name,timezone").eq("id", membership.organization_id).single(),
    supabase.rpc("get_my_assigned_coach"),
    supabase.from("client_intakes").select("primary_goal,completed_at,version").eq("organization_id", membership.organization_id).eq("client_user_id", userId).order("version", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("client_sleep_scores").select("log_date,score").eq("organization_id", membership.organization_id).eq("client_user_id", userId).order("log_date", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("workout_session_reports").select("workout_assignment_id,workout_date,completed_at,score_snapshot").eq("organization_id", membership.organization_id).eq("client_user_id", userId).order("completed_at", { ascending: false, nullsFirst: false }).order("workout_date", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("client_workout_summaries").select("workout_assignment_id,workout_date,completed_at,score")
      .eq("organization_id", membership.organization_id).eq("client_user_id", userId)
      .order("completed_at", { ascending: false, nullsFirst: false }).order("workout_date", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("workout_assignments").select("id,title,status,scheduled_date")
      .eq("organization_id", membership.organization_id).eq("client_user_id", userId)
      .in("status", ["assigned", "in_progress"]).order("status", { ascending: false }).order("scheduled_date").limit(1).maybeSingle(),
  ]);
  const coach = coaches?.[0];
  const coachName = coach?.preferred_name || coach?.full_name;
  const testName = betaClientName(membership);
  const imageUrl = testName ? null : await getProfileImageUrl(supabase, profile?.avatar_path);
  const name = testName ?? (profile?.preferred_name || profile?.full_name || "Client");
  const intake = intakeResult.data;
  const savedDate = intake && localDateInTimeZone(intake.completed_at, organization?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE);
  const legacy = legacySession.data;
  const coached = coachedSession.data;
  const recent = coached && (!legacy || (coached.completed_at ?? coached.workout_date) >= (legacy.completed_at ?? legacy.workout_date))
    ? coached : legacy;
  const legacyScore = legacy?.score_snapshot as SessionScore | undefined;
  const sessionScore = recent === coached ? coached?.score ?? null
    : legacyScore?.status === "scored" ? legacyScore.value : null;
  const scoreError = !recent && !!(legacySession.error || coachedSession.error);
  const intakeCard = <Link className={`${ui.surface} ${ui.intakeLink}`} href="/client/profile/intake" prefetch={false}>
        <span>
          <strong>View intake</strong>
          <small>{intakeResult.error ? "Status unavailable" : intake && savedDate ? `${displayIntakeGoal(intake.primary_goal)} · Saved ${clientDayLabel(savedDate, { year: "numeric" })} · Version ${intake.version}` : "No saved intake yet"}</small>
        </span>
        <span aria-hidden="true">›</span>
      </Link>;
  return <DashboardShell compact gymName={organization?.name ?? "Ravoge gym"} name={name} role="client">
    <div className={ui.stack}>
      <header className={ui.identity}>
        <ProfilePhoto url={imageUrl} name={name} size="small" />
        <div>
          <h1>{name}</h1>
          {coachName && <p className={ui.muted}>Coach {coachName}</p>}
        </div>
      </header>
      {currentWorkout.data && <section className={ui.surface} aria-labelledby="current-workout-heading">
        <h2 id="current-workout-heading">Current workout</h2>
        <p>{clientWorkoutTitle(currentWorkout.data.title)}</p>
        <Link className={styles.action} href={`/client/workouts/${currentWorkout.data.id}`}>
          {currentWorkout.data.status === "in_progress" ? "Resume workout" : "Open workout"}
        </Link>
      </section>}
      {!intake && intakeCard}
      <section className={styles.clientScores} aria-labelledby="client-scores-heading">
        <h2 id="client-scores-heading">Your scores</h2>
        <article className={styles.metricCard}>
          <span>{coached && recent === coached || legacyScore && isWorkoutCompletionScore(legacyScore.version) ? "Latest workout completion score" : "Latest workout score"}</span>
          <strong>{scoreError ? "Unavailable" : sessionScore !== null ? `${sessionScore}/100` : recent ? "Score unavailable" : "No score yet"}</strong>
          {recent
            ? <Link className={styles.scoreLink} href={`/client/workouts/${recent.workout_assignment_id}`}>{clientDayLabel(recent.workout_date, { year: "numeric" })} workout report</Link>
            : <small>{scoreError ? "Reload to try again." : "Workout reports show your recorded results."}</small>}
        </article>
        <article className={styles.metricCard}>
          <span>Latest sleep score</span>
          <strong>{sleep.error ? "Unavailable" : sleep.data ? `${sleep.data.score}/100` : "No score logged"}</strong>
          {sleep.data && <small>Logged for {clientDayLabel(sleep.data.log_date, { year: "numeric" })}</small>}
          <Link className={styles.scoreLink} href="/client/my-day#sleep">Log sleep</Link>
        </article>
      </section>
      {!testName && <details className={`${ui.surface} ${ui.profileSettings}`}>
        <summary>Edit profile</summary>
        <ProfilePhotoForm imageUrl={imageUrl} name={name} role="client" />
        {profile && <ProfileDetailsForm defaults={profile} role="client" />}
      </details>}
      <AnnouncementPreferences />
      <SessionReportHistory supabase={supabase} organizationId={membership.organization_id} clientId={userId} role="client"/>
      {intake && intakeCard}
      <Link className={styles.scoreLink} href="/legal/client-privacy">Client Privacy Notice</Link>
    </div>
  </DashboardShell>;
}
