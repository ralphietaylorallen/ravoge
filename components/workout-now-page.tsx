import Link from "next/link";
import { redirect } from "next/navigation";
import { DashboardShell, dashboardStyles as styles } from "@/components/dashboard-shell";
import { CoachClientDirectory } from "@/components/coach-client-directory";
import { TrainSessionForm } from "@/components/train-session-form";
import { coachClientIntakeHref, selectTodayWorkout, workoutNowBuilderHref } from "@/lib/coach-workday";
import { savedWorkoutPreparation } from "@/lib/workout-preparation";
import { clientDayLabel } from "@/lib/client-display";
import { requireRole } from "@/lib/auth";
import { DEFAULT_ORGANIZATION_TIMEZONE, localDateInTimeZone } from "@/lib/timezone";
import workspace from "./coach-workspace.module.css";

const UUID = /^[0-9a-f-]{36}$/i;
type WorkoutNowQuery = { client?: string; workout?: string };

export async function WorkoutNowPage({ role, searchParams }: { role: "owner" | "coach"; searchParams: Promise<WorkoutNowQuery> }) {
  const { client: requested, workout: requestedWorkout } = await searchParams;
  const { membership, supabase, userId } = await requireRole(role);
  const gym = membership.organization_id;
  const [actor, org, members] = await Promise.all([
    supabase.from("profiles").select("full_name").eq("id", userId).single(),
    supabase.from("organizations").select("name,timezone").eq("id", gym).single(),
    role === "owner" ? supabase.from("organization_member_roles").select("user_id").eq("organization_id", gym).eq("role", "client").eq("status", "active") :
      supabase.from("coach_client_assignments").select("client_user_id").eq("organization_id", gym).eq("coach_user_id", userId).eq("status", "active"),
  ]);
  const ids = (members.data ?? []).map(row => "user_id" in row ? row.user_id : row.client_user_id);
  const { data: clients, error: clientError } = ids.length ? await supabase.from("profiles").select("id,full_name,preferred_name")
    .in("id", ids).eq("account_status", "active").order("full_name") : { data: [], error: null };
  const client = clients?.find(row => row.id === requested);
  const now = new Date();
  const timezone = org.data?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE;
  const today = localDateInTimeZone(now, timezone);
  const exactId = role === "coach" && requestedWorkout && UUID.test(requestedWorkout) ? requestedWorkout : undefined;
  const [intake, readiness, plans, drafts] = client ? await Promise.all([
    supabase.from("client_intakes").select("id").eq("organization_id", gym).eq("client_user_id", client.id)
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
  const current = workouts.find(workout => workout.status === "in_progress")
    ?? (role === "coach" ? selectTodayWorkout(workouts.filter(workout => workout.scheduled_date === today), now, timezone) : undefined);
  const otherWorkouts = workouts.filter(workout => workout.id !== current?.id);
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

  const workoutListError = directoryError || plans?.error;
  return <DashboardShell compact role={role} gymName={gymName} name={actorName}>
    <div className={workspace.workday}>
      <header className={workspace.workdayHeading}><div>{name && <p className={workspace.kicker}>{name}</p>}<h1>Workout Now</h1></div>
        <div className={workspace.actionStrip}>{client && <Link className={workspace.secondaryButton} href="/coach/workout-now">Change Client</Link>}
          <Link className={workspace.secondaryButton} href="/coach">← Today</Link></div>
      </header>
      {!client && !workoutListError && <CoachClientDirectory mode="workout" clients={(clients ?? []).map(row => ({
        id: row.id, name: row.preferred_name || row.full_name, photo: null,
      }))} />}
      {!!requested && !client && !workoutListError && <p role="alert" className={styles.notice}>This client is unavailable in your current gym or assigned client list.</p>}
      {workoutListError ? <p role="alert" className={styles.notice}>Saved workouts couldn’t be loaded. Refresh to try again.</p> : client && <>
        {workoutUnavailable && <p role="alert" className={styles.notice}>That workout is unavailable. Choose another workout or open the client’s profile.</p>}
        {current && <section className={workspace.focusCard} aria-label="Current workout">
          <div>
            <p className={workspace.kicker}>{current.status === "in_progress" ? "In progress" : "Today"}</p>
            <h2>{current.title}</h2>
          </div>
          <Link className={workspace.primaryButton} href={`${clientPath}/workouts/${current.id}?mode=now`}>
            {current.status === "in_progress" ? "Resume Workout" : "Preview Workout"}
          </Link>
        </section>}
        {trainingError ? <p role="alert" className={styles.notice}>Intake could not be loaded for generation. Refresh to try again.</p> :
          <TrainSessionForm key={client.id} clientId={client.id} workoutNow hasIntake={!!intake?.data} intakeReviewRequired={intakeRequired} />}
        {(otherWorkouts.length > 0 || !!drafts?.data?.length || !!drafts?.error) && <details className={workspace.disclosure}>
          <summary>Saved workouts and drafts</summary>
          {otherWorkouts.length > 0 && <ul className={workspace.agendaList}>{otherWorkouts
            .map(workout => <li key={workout.id}><Link className={`${workspace.agendaRow} ${workspace.workoutOption}`} href={`${clientPath}/workouts/${workout.id}?mode=now`}>
              <span className={workspace.rowDetails}><strong>{workout.title}</strong><small>{workout.scheduled_date === today ? "Today" : clientDayLabel(workout.scheduled_date)}</small></span>
              <span className={workspace.rowAction}>{workout.status === "in_progress" ? "Resume Workout" : "Preview Workout"} <span aria-hidden="true">›</span></span>
            </Link></li>)}</ul>}
          {drafts?.error && <p role="alert" className={styles.notice}>Saved drafts couldn’t be loaded. Refresh to try again.</p>}
          {!!drafts?.data?.length && <ul className={workspace.agendaList}>{drafts.data.map(draft => {
            const saved = savedWorkoutPreparation(draft.generation_context?.coachDraft);
            const date = draft.generation_context?.plannedDate ?? saved?.scheduledDate;
            const stale = draft.generation_context?.intakeReviewRequired === true;
            const href = stale && date && draft.generation_context?.plannedTime
              ? `/coach/plan-workouts?client=${client.id}&date=${date}&time=${String(draft.generation_context.plannedTime).slice(0, 5)}#generate-workout`
              : stale ? "#train-session" : `${clientPath}/prescriptions/${draft.id}`;
            return <li key={draft.id}><Link className={`${workspace.agendaRow} ${workspace.workoutOption}`} href={href}>
              <span className={workspace.rowDetails}><strong>{saved?.title ?? draft.title}</strong><small>{date ? clientDayLabel(date) : "Draft"}</small></span>
              <span className={workspace.rowAction}>{stale ? "Regenerate for updated intake" : "Review Draft"} <span aria-hidden="true">›</span></span>
            </Link></li>;
          })}</ul>}
        </details>}
        <div className={workspace.actionStrip}>
          <Link className={workspace.secondaryButton} href={workoutNowBuilderHref(client.id, now, timezone)}>Build a Workout</Link>
          <Link className={workspace.secondaryButton} href={clientPath}>Client Profile</Link>
          <Link className={workspace.secondaryButton} href={coachClientIntakeHref(client.id)}>Intake</Link>
        </div>
      </>}
    </div>
  </DashboardShell>;
}
