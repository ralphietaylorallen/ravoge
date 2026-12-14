import { SessionReportHistory } from "@/components/session-report-history";
import { kilogramsToPounds } from "@/lib/weight-units";
import Link from "next/link";
import { notFound } from "next/navigation";

import { OperationsTabs } from "@/components/operations-tabs";
import { CoachClientActions } from "@/components/coach-client-actions";

import { ProgressChart } from "@/components/progress-chart";
import { ClientLogHistory } from "@/components/client-log-history";
import { localDateInTimeZone, localDateStartIso } from "@/lib/timezone";


import { BaselineSummary, type BaselineRecord } from "@/components/baseline-summary";
import { DashboardShell, dashboardStyles as styles } from "@/components/dashboard-shell";
import { ProfilePhotoForm } from "@/components/profile-photo-editor";
import { WorkoutGenerationStatus } from "@/components/workout-generation-status";
import { IntakeForm } from "@/components/intake-form";
import { requireRole } from "@/lib/auth";
import { getProfileImageUrl } from "@/lib/profile-images";
import workspace from "@/components/coach-workspace.module.css";
import type { InjurySpot } from "@/lib/intake-history";

type WorkoutExercise = { exercise_name: string; id: string; load: number | null; load_unit: string | null; reps: number; sets: number; sort_order: number };
type WorkoutAssignment = { id: string; scheduled_date: string; scheduled_time: string | null; status: string; title: string; workout_exercises: WorkoutExercise[] };
type ClientState = { confidence: { overall?: string }; constraint_tags: string[]; current_readiness: number; movement_tolerance: number; recovery_capacity: number; training_experience: number; volume_tolerance: number };
type IntakeRow = Record<string, unknown> & { created_at: string; primary_goal: string; version: number };
type DraftPrescription = { id: string; generated_at: string; status: string; title: string };

function level(score: number) {
  if (score < 0.4) return "Conservative";
  if (score < 0.7) return "Moderate";
  return "Developed";
}

const noticeMessages: Record<string, string> = {
  "prescription-assigned": "The reviewed workout is now assigned to this client.",
  "prescription-unavailable": "A recommendation could not be generated. Complete the intake and confirm at least three safe exercises are supported by available gym equipment.",
};

export default async function CoachClientPage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<{ notice?: string; tab?: string; saved?: string }> }) {
  const { clientId } = await params;
  const { notice, tab: requestedTab, saved } = await searchParams;

  const { membership, supabase, userId } = await requireRole("coach");
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) notFound();
  const { data: relationship } = await supabase.from("coach_client_assignments").select("client_user_id,status").eq("organization_id", membership.organization_id).eq("coach_user_id", userId).eq("client_user_id", clientId).eq("status", "active").maybeSingle();
  if (!relationship) notFound();

  const [{ data: coachProfile }, { data: clientProfile }, { data: organization }, { data: workouts }, { data: intakeRows, error: intakeError }, { data: stateRows }, { data: prescriptionRows }, { data: baselineRows, error: baselineError }, { data: inbodyRows, error: inbodyError }] = await Promise.all([
    supabase.from("profiles").select("full_name").eq("id", userId).single(),
    supabase.from("profiles").select("full_name,preferred_name,bio,avatar_path,account_status").eq("id", clientId).single(),
    supabase.from("organizations").select("name,timezone").eq("id", membership.organization_id).single(),
    supabase.from("workout_assignments").select("id,title,scheduled_date,scheduled_time,status,workout_exercises(id,exercise_name,sets,reps,load,load_unit,sort_order)").eq("organization_id", membership.organization_id).eq("coach_user_id", userId).eq("client_user_id", clientId).order("scheduled_date", { ascending: false }),
    supabase.from("client_intakes").select("*").eq("organization_id", membership.organization_id).eq("client_user_id", clientId).order("version", { ascending: false }),
    supabase.from("client_states").select("training_experience,recovery_capacity,current_readiness,movement_tolerance,volume_tolerance,constraint_tags,confidence").eq("organization_id", membership.organization_id).eq("client_user_id", clientId).order("calculated_at", { ascending: false }).limit(1),
    supabase.from("generated_prescriptions").select("id,title,status,generated_at").eq("organization_id", membership.organization_id).eq("coach_user_id", userId).eq("client_user_id", clientId).order("generated_at", { ascending: false }),
    supabase.from("client_intake_baselines").select("*").eq("organization_id", membership.organization_id).eq("client_user_id", clientId),
    supabase.from("client_body_composition_assessments").select("intake_id,inbody_score,body_fat_percentage,weight_kg,skeletal_muscle_mass_kg,measured_at,body_fat_mass_kg,bmi,visceral_fat_level,ecw_tbw,bmr_kcal").eq("organization_id", membership.organization_id).eq("client_user_id", clientId),
  ]);
  if (!clientProfile) notFound();
  const now = new Date();
  const timezone = organization?.timezone ?? "America/Denver";
  const today = localDateInTimeZone(now, timezone);
  const { data: bookings } = await supabase.from("bookings").select("id,starts_at,ends_at,timezone,status,session_type")
    .eq("organization_id", membership.organization_id).eq("client_user_id", clientId).eq("coach_user_id", userId)
    .eq("status", "scheduled").gte("starts_at", localDateStartIso(today, timezone)!).order("starts_at");
  const latestIntake = (intakeRows?.[0] ?? null) as IntakeRow | null;
  const tab = ["workouts", "progress", "intake", "metrics", "notes"].includes(requestedTab ?? "")
    ? requestedTab!
    : latestIntake ? "workouts" : "intake";
  const [{data:injuryRows,error:injuryError},{data:gymHours,error:hoursError},readiness] = await Promise.all([
    supabase.from("client_injury_spots").select("details").eq("organization_id",membership.organization_id).eq("client_user_id",clientId).is("removed_at",null).order("created_at"),
    supabase.from("organization_hours").select("day_of_week,is_closed").eq("organization_id",membership.organization_id),
    tab === "intake" && latestIntake && !intakeError
      ? supabase.rpc("get_workout_generation_readiness", { target_client_user_id: clientId }).abortSignal(AbortSignal.timeout(5000))
      : null,
  ]);
  const savedIntake = saved ? intakeRows?.find(intake => intake.id === saved) : undefined;
  const intakeUnavailable = intakeError || baselineError || inbodyError || injuryError || hoursError;
  const intakeReviewId = readiness?.data?.needsSafetyReview === true && readiness.data.intakeId === latestIntake?.id
    ? String(readiness.data.intakeId) : null;
  const availableDays=gymHours?.length ? gymHours.filter(h=>!h.is_closed).length : 7;
  const baselineByIntake = new Map((baselineRows ?? []).map((row) => [row.intake_id, row]));
  const baselineRecords = (intakeRows ?? []).flatMap((intake) => {
    const baseline = baselineByIntake.get(intake.id);
    const inbody = (inbodyRows ?? []).find((row) => row.intake_id === intake.id);
    return baseline ? [{ ...baseline, version: intake.version, completed_at: intake.completed_at, inbody_score: inbody?.inbody_score, body_fat_percentage: inbody?.body_fat_percentage } as BaselineRecord] : [];
  });
  const currentBaseline = latestIntake ? baselineByIntake.get(latestIntake.id) : undefined;
  const currentInBody = inbodyRows?.find(row => row.intake_id === latestIntake?.id);
  const latestState = (stateRows?.[0] ?? null) as ClientState | null;
  const prescriptions = (prescriptionRows ?? []) as DraftPrescription[];
  const clientName = clientProfile.preferred_name || clientProfile.full_name;
  const clientImageUrl = await getProfileImageUrl(supabase, clientProfile.avatar_path);


  const basePath=`/coach/clients/${clientId}`;
  const assignedWorkouts=(workouts??[]) as WorkoutAssignment[];
  const nextSessions = (bookings ?? []).filter(booking => Date.parse(booking.ends_at) > now.getTime());
  const runningWorkout = assignedWorkouts.find(workout => workout.status === "in_progress");
  const workoutHref = runningWorkout ? `${basePath}/workouts/${runningWorkout.id}?mode=now` :
    `/coach/workout-now?client=${clientId}`;
  return <DashboardShell compact gymName={organization?.name ?? "Ravoge gym"} name={coachProfile?.full_name ?? "Coach"} role="coach">
    <Link className={styles.backLink} href="/coach/clients">← My Clients</Link>
    <div className={styles.detailHeader}>
      <div className={styles.profileHero}>
        <ProfilePhotoForm imageUrl={clientImageUrl} name={clientName} organizationId={membership.organization_id} role="coach" targetUserId={clientId} />
        <div><p className={styles.eyebrow}>Client · {organization?.name}</p><h2 className={styles.detailTitle}>{clientName}</h2><p className={styles.profileMeta}>{latestIntake ? String(latestIntake.primary_goal).replaceAll("_", " ") : intakeError ? "Intake status unavailable" : "Intake pending"}</p></div>
      </div>
    </div>
    <CoachClientActions clientId={clientId} hasIntake={!!latestIntake} workoutHref={workoutHref}
      workoutLabel={runningWorkout ? "Resume Workout" : "Workout Now"} />

    <OperationsTabs active={tab} basePath={basePath} tabs={[{id:"intake",label:"Intake"},{id:"workouts",label:"Workout Plan"},{id:"progress",label:"Progress"},{id:"metrics",label:"Metrics"},{id:"notes",label:"Notes"}]}/>
    {notice&&noticeMessages[notice]&&<p className={styles.notice} role="status">{noticeMessages[notice]}</p>}
    {tab==="workouts"&&<>
      {!!nextSessions.length && <details className={styles.operationCard}><summary>Upcoming sessions</summary><div className={styles.form}>{nextSessions.map(booking=><Link className={styles.todayWorkout} key={booking.id} href={`${basePath}/sessions/${booking.id}?mode=prepare`}><strong>{new Date(booking.starts_at).toLocaleString("en-US",{timeZone:booking.timezone,dateStyle:"medium",timeStyle:"short"})}</strong><span>{booking.session_type === "Intake" ? "Open intake" : "Prepare workout"} →</span></Link>)}</div></details>}

      <section className={styles.operationCard}><div className={styles.sectionHeading}><h3>Workout log</h3></div>
      {prescriptions.filter(item=>item.status==="draft").map(item=><Link className={styles.todayWorkout} key={item.id} href={`${basePath}/prescriptions/${item.id}`}><strong>{item.title}</strong><span>Review draft →</span></Link>)}
      {assignedWorkouts.length?<ul className={styles.workoutPlanList}>{assignedWorkouts.map(workout=><li id={`workout-${workout.id}`} key={workout.id}><Link href={`${basePath}/workouts/${workout.id}`}><div><strong>{workout.title}</strong><small>{workout.scheduled_date}{workout.scheduled_time?` · ${workout.scheduled_time.slice(0,5)}`:""} · {workout.workout_exercises.length} exercises</small></div><span className={workout.status==="completed"?styles.successPill:styles.mutedPill}>{workout.status.replaceAll("_"," ")}</span><span aria-hidden="true">→</span></Link></li>)}</ul>:<p className={styles.empty}>No workouts assigned yet. Open Plan to prepare a booked session.</p>}
      </section>
    </>}
    {tab === "intake" && <section id="intake-evaluation" className={styles.intakeSection} aria-labelledby="intake-heading">
      <div className={styles.sectionHeading}>
        <div><h3 id="intake-heading">Intake evaluation</h3>
          {latestIntake && <p className={styles.profileMeta}>Latest intake saved {new Date(latestIntake.created_at).toLocaleString("en-US", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" })} · Version {latestIntake.version}</p>}
        </div>
        <Link href={`${basePath}/book?kind=intake`}>Schedule intake</Link>
      </div>
      {savedIntake && <p className={styles.notice} role="status">
        Intake saved · Version {savedIntake.version}{savedIntake.id !== latestIntake?.id ? " · A newer assessment is also available." : ""}
      </p>}
      {latestIntake && readiness?.data?.needsSafetyReview === false && <div className={workspace.actionStrip}>
        <Link className={workspace.primaryButton} href={`/coach/plan-workouts?client=${clientId}#generate-workout`}>Generate Workout</Link>
        <Link className={workspace.secondaryButton} href={`${basePath}?tab=workouts`}>View training plan</Link>
      </div>}
      {intakeUnavailable ? <p role="alert">The saved intake, measurements, or gym hours couldn’t be loaded. Reload before editing this intake.</p>
        : <>
          {readiness?.error && <p role="alert">Training review status couldn’t be loaded. Reload to check it.</p>}
          {intakeReviewId && <WorkoutGenerationStatus clientId={clientId} intakeId={intakeReviewId} />}
          <IntakeForm key={String(latestIntake?.id ?? "new")} clientId={clientId} defaults={(latestIntake ?? {}) as never}
            baseline={currentBaseline} inbody={currentInBody}
            inbodyDate={currentInBody ? localDateInTimeZone(currentInBody.measured_at, timezone) : undefined}
            injurySpots={(injuryRows ?? []).map(row => row.details as InjurySpot)}
            availableDays={availableDays} />
          {baselineRecords.length > 0 && <details className={styles.operationCard}>
            <summary>Previous assessments</summary><BaselineSummary records={baselineRecords} />
          </details>}
        </>}
    </section>}
    {tab==="progress"&&<><SessionReportHistory supabase={supabase} organizationId={membership.organization_id} clientId={clientId} role="coach"/><ProgressChart metrics={[{label:"Weight",unit:"lb",points:(inbodyRows??[]).filter(row=>row.weight_kg!==null).map(row=>({date:row.measured_at,value:kilogramsToPounds(row.weight_kg)!}))},{label:"Body fat",unit:"%",points:(inbodyRows??[]).filter(row=>row.body_fat_percentage!==null).map(row=>({date:row.measured_at,value:Number(row.body_fat_percentage)}))}]}/><BaselineSummary records={baselineRecords}/><ClientLogHistory supabase={supabase} organizationId={membership.organization_id} clientId={clientId}/></>}
    {tab==="metrics"&&<><section className={styles.operationCard}><h3>Latest assessment state</h3>{latestState?<div className={styles.stateGrid}><article><span>Training level</span><strong>{level(latestState.training_experience)}</strong></article><article><span>Recovery</span><strong>{level(latestState.recovery_capacity)}</strong></article><article><span>Readiness</span><strong>{level(latestState.current_readiness)}</strong></article><article><span>Movement tolerance</span><strong>{level(latestState.movement_tolerance)}</strong></article><article><span>Volume tolerance</span><strong>{level(latestState.volume_tolerance)}</strong></article><article><span>Confidence</span><strong>{latestState.confidence.overall??"Low"}</strong></article></div>:<p className={styles.empty}>Complete the intake to establish the Client’s state.</p>}</section><BaselineSummary records={baselineRecords}/></>}
    {tab==="notes"&&<section className={styles.operationCard}><h3>Coach notes</h3><p className={styles.empty}>{String(latestIntake?.coach_notes||"No intake notes recorded.")}</p><h3>About the Client</h3><p className={styles.empty}>{clientProfile.bio||"No About section yet."}</p><p className={styles.formHint}>Session notes are recorded within each workout.</p></section>}
  </DashboardShell>;
}
