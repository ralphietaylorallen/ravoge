import Link from "next/link";
import { redirect } from "next/navigation";
import { DashboardShell, dashboardStyles as styles } from "@/components/dashboard-shell";
import { CoachWorkoutBuilder } from "@/components/coach-workout-builder";
import { ProfilePhoto } from "@/components/profile-photo";
import { getProfileThumbnailUrl } from "@/lib/profile-images";
import { TrainSessionForm } from "@/components/train-session-form";
import { coachClientIntakeHref, selectTodayWorkout } from "@/lib/coach-workday";
import { savedWorkoutPreparation } from "@/lib/workout-preparation";
import { clientDayLabel } from "@/lib/client-display";
import { validateWorkoutBuildOptions } from "@/lib/workout-build-options";
import { requireRole } from "@/lib/auth";
import { DEFAULT_ORGANIZATION_TIMEZONE, localDateInTimeZone } from "@/lib/timezone";
import workspace from "./coach-workspace.module.css";

const UUID = /^[0-9a-f-]{36}$/i;
export type WorkoutNowQuery = { client?: string; workout?: string; type?: string; focus?: string; minutes?: string; sections?: string };

export async function WorkoutNowPage({ role, searchParams }: { role: "owner" | "coach"; searchParams: Promise<WorkoutNowQuery> }) {
  const query = await searchParams;
  const { client: requested, workout: requestedWorkout } = query;
  const defaults = validateWorkoutBuildOptions({
    type: query.type, focus: query.focus ?? null, duration: Number(query.minutes), sections: query.sections?.split(","),
  });
  const { membership, supabase, userId } = await requireRole(role);
  const gym = membership.organization_id;
  const [actor, org, members] = await Promise.all([
    supabase.from("profiles").select("full_name").eq("id", userId).single(),
    supabase.from("organizations").select("name,timezone").eq("id", gym).single(),
    role === "owner" ? supabase.from("organization_member_roles").select("user_id").eq("organization_id", gym).eq("role", "client").eq("status", "active") :
      supabase.from("coach_client_assignments").select("client_user_id").eq("organization_id", gym).eq("coach_user_id", userId).eq("status", "active"),
  ]);
  const ids = (members.data ?? []).map(row => "user_id" in row ? row.user_id : row.client_user_id);
  const { data: clients, error: clientError } = ids.length ? await supabase.from("profiles").select("id,full_name,preferred_name,avatar_path")
    .in("id", ids).eq("account_status", "active").order("full_name") : { data: [], error: null };
  const client = clients?.find(row => row.id === requested);
  const now = new Date();
  const timezone = org.data?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE;
  const today = localDateInTimeZone(now, timezone);
  const exactId = role === "coach" && requestedWorkout && UUID.test(requestedWorkout) ? requestedWorkout : undefined;
  const [intake, readiness, plans, drafts] = client ? await Promise.all([
    supabase.from("client_intakes").select("id,primary_goal,session_duration_minutes").eq("organization_id", gym).eq("client_user_id", client.id)
      .order("version", { ascending: false }).limit(1).maybeSingle(),
    supabase.rpc("get_workout_generation_readiness", { target_client_user_id: client.id }),
    (() => {
      const query = supabase.from("workout_assignments").select("id,title,status,scheduled_date,scheduled_time").eq("organization_id", gym)
        .eq("coach_user_id", userId).eq("client_user_id", client.id)
        .in("status", ["assigned", "in_progress"]);
      if (exactId) return query.eq("id", exactId).limit(1);
      if (role === "owner") return query.eq("scheduled_date", today).order("scheduled_time", { nullsFirst: false }).limit(10);
      return query.order("scheduled_date", { ascending: false }).order("scheduled_time", { nullsFirst: false });
    })(),
    role === "coach" && !exactId ? supabase.from("generated_prescriptions")
      .select("id,title,generation_context").eq("organization_id", gym).eq("coach_user_id", userId)
      .eq("client_user_id", client.id).eq("status", "draft").neq("engine_version", "prescription-v0.2")
      .order("generated_at", { ascending: false }) : null,
  ]) : [null, null, null, null];
  const directoryError = members.error || clientError;
  const trainingError = intake?.error || readiness?.error;
  const failed = directoryError || plans?.error || trainingError;
  const name = client?.preferred_name || client?.full_name;
  const plan = role === "owner" ? selectTodayWorkout(plans?.data ?? [], now, timezone) : undefined;
  const selectedWorkout = exactId && plans?.data?.[0];
  if (client && selectedWorkout && !plans?.error) redirect(`/coach/clients/${client.id}/workouts/${selectedWorkout.id}?mode=now`);
  const workoutUnavailable = !!requestedWorkout && !selectedWorkout;
  const clientPath = `/coach/clients/${client?.id}`;
  const workouts = plans?.data ?? [];
  const intakeRequired = readiness?.data?.needsSafetyReview === true;
  const gymName = org.data?.name ?? "Ravoge gym";
  const actorName = actor.data?.full_name ?? role;

  if (role === "owner") return <DashboardShell compact role={role} gymName={gymName} name={actorName}>
    <div className={styles.quickActions}><Link href="/owner" className={styles.backLink}>← Dashboard</Link></div>
    <div className={styles.pageHeading}><div><p className={styles.eyebrow}>Train without a booking</p><h2>Workout Now</h2>
      <p className={styles.profileMeta}>Select a Client, check readiness, then review and start their workout. For a session happening today.</p></div></div>
    <section className={styles.operationCard}>
      <form method="get" className={styles.form}><label className={styles.field}>Client
        <select name="client" required defaultValue={client?.id ?? ""}><option value="" disabled>Select a Client</option>
          {clients?.map(row => <option key={row.id} value={row.id}>{row.preferred_name || row.full_name}</option>)}</select>
      </label><button className={styles.action} disabled={!!members.error || !!clientError || !clients?.length}>Select Client</button></form>
      {!clients?.length && !failed && <p className={styles.empty}>No active Clients are available yet.</p>}
    </section>
    {requested && !client && !failed && <p role="alert" className={styles.notice}>This Client is unavailable in your current gym.</p>}
    {failed ? <p role="alert" className={styles.notice}>Client training details could not be loaded. Refresh to try again.</p> : client && <>
      <h3>{name}</h3>
      <TrainSessionForm key={client.id} clientId={client.id} role={role} workoutNow hasIntake={!!intake?.data}
        intakeReviewRequired={intakeRequired} plannedWorkoutTitle={plan?.title} />
      {!intake?.data && <Link className={styles.secondaryAction} href={`/owner/clients/${client.id}?tab=intake`}>Open Client intake</Link>}
    </>}
  </DashboardShell>;

  const choices = !client && !directoryError ? await Promise.all((clients ?? []).map(async row => ({
    id: row.id,
    name: row.preferred_name || row.full_name,
    photo: await getProfileThumbnailUrl(supabase, row.avatar_path),
  }))) : [];
  const retry = client ? `/coach/workout-now?client=${client.id}` : "/coach/workout-now";
  return <DashboardShell compact role={role} gymName={gymName} name={actorName}>
    <div className={workspace.workday}>
      <Link className={workspace.flowBack} href={client ? "/coach/workout-now" : "/coach"}>
        <span aria-hidden="true">←</span> {client ? "Select Client" : "Today"}
      </Link>
      {(directoryError || trainingError) ? <p role="alert" className={workspace.buildError}>
        {directoryError ? "Clients couldn’t be loaded." : "The intake couldn’t be loaded."} <Link href={retry}>Try again</Link>
      </p> : client ? <>
        {workoutUnavailable && <p role="alert" className={styles.notice}>That workout is unavailable.</p>}
        <CoachWorkoutBuilder key={client.id} clientId={client.id} name={name ?? "Client"}
          defaults={defaults} hasIntake={!!intake?.data} needsReview={intakeRequired} goal={intake?.data?.primary_goal}
          duration={intake?.data?.session_duration_minutes} intakeHref={coachClientIntakeHref(client.id)} />
        <details className={workspace.disclosure}>
          <summary>Saved and active workouts</summary>
          {plans?.error || drafts?.error ? <p role="alert">Workouts couldn’t be loaded. <Link href={retry}>Try again</Link></p>
            : workouts.length || drafts?.data?.length ? <ul className={workspace.agendaList}>
              {[...workouts].sort((a, b) => Number(b.status === "in_progress") - Number(a.status === "in_progress"))
                .map(workout => <li key={workout.id}>
                  <Link className={`${workspace.agendaRow} ${workspace.workoutOption}`} href={`${clientPath}/workouts/${workout.id}?mode=now`}>
                    <span className={workspace.rowDetails}><strong>{workout.title}</strong><small>{clientDayLabel(workout.scheduled_date)}</small></span>
                    <span className={workspace.rowAction}>{workout.status === "in_progress" ? "Resume workout" : "Preview workout"}</span>
                  </Link>
                </li>)}
              {drafts?.data?.map(draft => {
                const saved = savedWorkoutPreparation(draft.generation_context?.coachDraft);
                const date = draft.generation_context?.plannedDate ?? saved?.scheduledDate;
                return <li key={draft.id}><Link className={`${workspace.agendaRow} ${workspace.workoutOption}`} href={`${clientPath}/prescriptions/${draft.id}`}>
                  <span className={workspace.rowDetails}><strong>{saved?.title ?? draft.title}</strong><small>{date ? clientDayLabel(date) : "Draft"}</small></span>
                  <span className={workspace.rowAction}>Review draft</span>
                </Link></li>;
              })}
            </ul> : <p className={workspace.muted}>No saved workouts for this client.</p>}
        </details>
      </> : <>
        <header className={workspace.workdayHeading}><h1>Select Client</h1></header>
        {requested && <p role="alert" className={workspace.buildError}>This client is unavailable in your assigned client list.</p>}
        {choices.length ? <details open className={workspace.clientChoices}>
          <summary>Choose a client <span aria-hidden="true">⌄</span></summary>
          <ul>{choices.map(choice => <li key={choice.id}>
            <Link href={`/coach/workout-now?client=${choice.id}`}>
              <span aria-hidden="true"><ProfilePhoto name={choice.name} size="small" url={choice.photo} /></span>
              <span>{choice.name}</span>
            </Link>
          </li>)}</ul>
        </details> : <p className={workspace.todayEmpty}>No clients are assigned to you.</p>}
      </>}
    </div>
  </DashboardShell>;
}
