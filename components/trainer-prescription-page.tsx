import type { ProgramSession } from "@/lib/client-training-program";
import { savedWorkoutPreparation } from "@/lib/workout-preparation";
import { bookedWorkoutDuration, bookingWorkoutSlot, scheduledWorkoutTitle } from "@/lib/coach-workday";
import { canonicalPounds, poundsInText } from "@/lib/weight-units";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DashboardShell, dashboardStyles as styles } from "@/components/dashboard-shell";
import { GeneratePlannedWorkoutForm } from "@/components/generate-planned-workout-form";
import { PrepareSessionWorkout } from "@/components/prepare-session-workout";
import { PrescriptionReviewForm, type RecommendationExercise } from "@/components/prescription-review-form";
import { requireRole } from "@/lib/auth";
import { DEFAULT_ORGANIZATION_TIMEZONE, localDateInTimeZone } from "@/lib/timezone";
import type { SavedWorkoutContext, HistoricalWorkoutEvidence, HistoricalWorkoutProvenance, HistoricalCoachReview } from "@/lib/saved-workout-context";
import { workoutBuildHref, validateWorkoutBuildOptions } from "@/lib/workout-build-options";
import workspace from "./coach-workspace.module.css";
import { TRAINING_FOCUS } from "@/lib/training-focus";



import type { LoadPrescription } from "@/lib/starting-load";


export async function TrainerPrescriptionPage({ params, role="coach", searchParams }: { role?:"coach"|"owner"; params: Promise<{ clientId: string; prescriptionId: string }>; searchParams?: Promise<{ mode?: string }> }) {
  const { clientId, prescriptionId } = await params;
  const mode = (await searchParams)?.mode;
  const preparing = mode === "prepare" || mode === "plan";
  const { membership, supabase, userId } = await requireRole(role);
  if (!/^[0-9a-f-]{36}$/i.test(clientId) || !/^[0-9a-f-]{36}$/i.test(prescriptionId)) notFound();
  const [{ data: coach }, { data: client }, { data: organization }, { data: prescription }, { data: library }, { data: loadRules }] = await Promise.all([
    supabase.from("profiles").select("full_name").eq("id", userId).single(),
    supabase.from("profiles").select("full_name").eq("id", clientId).single(),
    supabase.from("organizations").select("name,timezone").eq("id", membership.organization_id).single(),
    supabase.from("generated_prescriptions").select("id,title,objective,estimated_duration_minutes,volume_intent,rationale,original_recommendation,status,engine_version,generation_context").eq("id", prescriptionId).eq("organization_id", membership.organization_id).eq("coach_user_id", userId).eq("client_user_id", clientId).eq("status", "draft").maybeSingle(),
    supabase.from("exercise_library").select("id,name,default_rep_min,default_set_min,equipment_requirements").eq("is_active", true).order("name"),
    supabase.from("exercise_load_rules").select("exercise_id,organization_id,version,weight_semantics,prescription_type").eq("active", true).order("version", { ascending: false }),
  ]);
  if (!client || !prescription) notFound();
  const catalog = prescription.engine_version === "prescription-v0.4-catalog";
  const { data: swaps } = catalog && role === "coach" ? await supabase.rpc("get_catalog_draft_swaps", {
    target_draft: prescriptionId,
  }) : { data: null };
  const savedDraft=savedWorkoutPreparation(prescription.generation_context?.coachDraft);
  const draftRows = (savedDraft?.exercises ?? prescription.original_recommendation) as RecommendationExercise[];
  const hasPendingLoad = draftRows.some(row => row.load == null && row.loadPrescription?.calibrationRequired);
  const { data: refreshedLoads } = hasPendingLoad && !prescription.generation_context?.intakeReviewRequired
    ? await supabase.rpc("preview_workout_starting_loads", { target_prescription_id: prescriptionId }) : { data: [] };
  const proposals = new Map((refreshedLoads as { exerciseId: string; load: number; loadPrescription: LoadPrescription }[] | null ?? [])
    .map(item => [item.exerciseId, item]));
  const reviewRows = draftRows.map(row => {
    const proposal = row.load == null ? proposals.get(row.libraryExerciseId) : undefined;
    return proposal ? { ...row, load: proposal.load, loadUnit: "lb", loadPrescription: proposal.loadPrescription } : row;
  });
  const recommendation = prescription.original_recommendation as RecommendationExercise[];
  const bookingId=typeof prescription.generation_context?.preparedBookingId==="string"?prescription.generation_context.preparedBookingId:undefined;
  const {data:preparedBooking}=bookingId?await supabase.from("bookings").select("starts_at,ends_at,timezone,status").eq("id",bookingId).eq("organization_id",membership.organization_id).eq("coach_user_id",userId).eq("client_user_id",clientId).maybeSingle():{data:null};
  if(bookingId&&(!preparedBooking||preparedBooking.status!=="scheduled"))return <DashboardShell compact gymName={organization?.name??"Ravoge gym"} name={coach?.full_name??"Coach"} role={role}><p role="alert">This session changed or was cancelled. Reopen the scheduled session before editing its workout.</p><Link href={`/${role}/clients/${clientId}`}>Back to Client</Link></DashboardShell>;
  const scheduledDuration = prescription.generation_context?.scheduledDurationMinutes ?? undefined;
  if (preparedBooking && scheduledDuration !== bookedWorkoutDuration(preparedBooking)) {
    return <DashboardShell compact gymName={organization?.name ?? "Ravoge gym"} name={coach?.full_name ?? "Coach"} role={role}>
      <p role="alert">Generate a fresh draft to fit the current appointment length.</p>
      <Link href={`/coach/clients/${clientId}/sessions/${bookingId}?mode=prepare`}>Open scheduled session</Link>
    </DashboardShell>;
  }

  const plannedDate = typeof prescription.generation_context?.plannedDate === "string" ? prescription.generation_context.plannedDate : undefined;
  const plannedTime = typeof prescription.generation_context?.plannedTime === "string" ? prescription.generation_context.plannedTime : undefined;
  const slot = preparedBooking ? bookingWorkoutSlot(preparedBooking) : plannedDate && plannedTime ? { date: plannedDate, time: plannedTime } : undefined;
  const planHref = `/coach/plan-workouts?client=${clientId}${slot ? `&date=${slot.date}` : ""}`;
  const returnToPlan = role === "coach" && (mode === "plan" || !!plannedDate);
  const snapshot = prescription.generation_context?.trainingSnapshot as SavedWorkoutContext | undefined;
  const savedProgramSession = prescription.generation_context?.programSession as ProgramSession | undefined;
  const programSession = savedProgramSession && Number.isInteger(savedProgramSession.phase)
    && Number.isInteger(savedProgramSession.week) && Number.isInteger(savedProgramSession.day)
    && typeof savedProgramSession.emphasis === "string" ? savedProgramSession : undefined;
  const evidence=prescription.generation_context?.evidence as HistoricalWorkoutEvidence|undefined;
  const provenance=prescription.generation_context?.provenanceAudit as HistoricalWorkoutProvenance|undefined;
  const coachReview=prescription.generation_context?.coachReview as HistoricalCoachReview | undefined;
  const currentRules = new Map<string, NonNullable<typeof loadRules>[number]>();
  for (const rule of loadRules ?? []) {
    const previous = currentRules.get(rule.exercise_id);
    if (!previous || !previous.organization_id && rule.organization_id) currentRules.set(rule.exercise_id, rule);
  }
  const exerciseOptions = (library ?? []).filter(e => !snapshot || snapshot.candidates.some(c => c.id === e.id)).map(e => ({ ...e,
    weight_semantics: currentRules.get(e.id)?.weight_semantics, prescription_type: currentRules.get(e.id)?.prescription_type }));
  const fallback = prescription.engine_version.endsWith("-fallback");
  const programFallback = prescription.generation_context?.generationDetails?.model === "ravoge-program-v1";
  const today = localDateInTimeZone(new Date(), organization?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE);
  const assignedDate = slot?.date ?? savedDraft?.scheduledDate ?? today;
  const builderHref = workoutBuildHref(clientId, validateWorkoutBuildOptions(prescription.generation_context?.workoutBuild));
  const retryHref = bookingId ? `/${role}/clients/${clientId}/sessions/${bookingId}` : `/${role}/workout-now?client=${clientId}`;
  return <DashboardShell compact gymName={organization?.name ?? "Ravoge gym"} name={coach?.full_name ?? "Coach"} role={role}>
    <Link className={styles.backLink} href={mode === "now" ? builderHref : returnToPlan ? planHref : bookingId ? `/${role}/clients/${clientId}/sessions/${bookingId}${preparing ? "?mode=prepare" : ""}` : `/${role}/clients/${clientId}`}>{mode === "now" ? "← Build your workout" : returnToPlan ? "← Back to Plan" : bookingId ? "← Back to session" : `← Back to ${client.full_name}`}</Link>
    {catalog ? <header className={workspace.workdayHeading}><div>
      <h1>Your workout is ready</h1>
      <p className={workspace.muted}>{client.full_name} · {prescription.objective}</p>
      <p className={workspace.kicker}>{scheduledDuration ?? prescription.estimated_duration_minutes} min · {reviewRows.length} exercises</p>
    </div></header> : <div className={styles.pageHeading}><div><p className={styles.eyebrow}>{client.full_name}’s workout</p><h2>Workout ready</h2></div><p>{scheduledDuration ?? prescription.estimated_duration_minutes} min · {programSession?.emphasis ?? prescription.objective}</p></div>}
    {programSession && <div className={styles.notice}>
      <p>{typeof programSession.phaseName === "string" ? programSession.phaseName : `Phase ${programSession.phase}`} · Week {programSession.week} · Session {programSession.day}</p>
    </div>}
    {fallback && <section className={styles.operationCard} role="status">
      <h3>Backup draft ready to review</h3>
      <p>{prescription.generation_context?.fallbackReason === "invalid_output"
        ? "The AI draft did not pass validation. Review the backup workout below or try generating again."
        : "AI generation did not complete. Review the backup workout below or try generating again."}</p>
      <Link className={styles.secondaryAction} href={retryHref}>{bookingId ? "Return to scheduled session" : "Back to Workout Now"}</Link>
    </section>}
    {bookingId&&preparedBooking&&<p className={styles.notice}>Prepared for <Link href={`/${role}/clients/${clientId}/sessions/${bookingId}`}>{new Date(preparedBooking.starts_at).toLocaleString("en-US",{timeZone:preparedBooking.timezone,dateStyle:"full",timeStyle:"short"})}</Link>. The day-of-session readiness check is still required separately.</p>}
    {prescription.generation_context?.intakeReviewRequired&&<p role="alert">Intake updated. Generate a new workout before assigning.</p>}
    <PrescriptionReviewForm workoutNow={role === "coach" && assignedDate <= today} showProgramBlocks={!!programSession || catalog} catalogSwaps={catalog ? swaps ?? {} : undefined} automaticTitle={role === "coach"}
      scheduledTime={role === "coach" ? slot?.time.slice(0, 5) : undefined} lockedSchedule={!!slot}
      weightCapabilities={snapshot?.weightCapabilities} quality={prescription.engine_version.startsWith("prescription-v0.4-")} clientId={clientId}
      duration={savedDraft?.duration ?? prescription.estimated_duration_minutes} scheduledDuration={scheduledDuration} exerciseOptions={exerciseOptions} exercises={reviewRows}
      prescriptionId={prescriptionId} scheduledDate={assignedDate}
      title={role === "coach" && slot ? scheduledWorkoutTitle(slot.date, slot.time) : savedDraft?.title ?? prescription.title}
      instructions={savedDraft?.instructions} draftRevision={Number(prescription.generation_context?.preparationRevision??0)} bookingId={bookingId} />
    <details className={styles.operationCard}><summary>Plan details</summary>{programSession?.decision?.reason && <p>{programSession.decision.reason}</p>}<section className={styles.rationalePanel}><div><span>Objective</span><strong>{prescription.objective}</strong></div><div><span>Duration</span><strong>{prescription.estimated_duration_minutes} minutes</strong></div><div><span>Volume intent</span><strong>{prescription.volume_intent}</strong></div><p>{poundsInText(prescription.rationale)}</p></section>
    <section className={styles.operationCard} aria-label="Generation evidence">
      <h3>Why this draft</h3>
      {coachReview&&<><p>{coachReview.goalSupport}</p><h4>Your weekly structure</h4><ul>{coachReview.weeklyPlan.map(d=><li key={d.day}>Session {d.day}: {d.focus}</li>)}</ul><h4>Adaptations and next steps</h4><ul>{coachReview.injuryAdaptations.map(a=><li key={a}>{a}</li>)}</ul><p>Progress when: {coachReview.progression}</p><p>Reduce or stop when: {coachReview.regression}</p>{coachReview.unresolvedQuestions.length>0&&<><h4>Review with the Client</h4><ul>{coachReview.unresolvedQuestions.map(q=><li key={q}>{q}</li>)}</ul></>}</>}
      {prescription.generation_context?.intakeReviewRequired && <p role="alert">The intake or injury history changed. Create a fresh workout before assigning this draft.</p>}
      {provenance&&<><p>Gym programming: <strong>{provenance.gymPercentage}%</strong> · {provenance.gymBouts} of {provenance.totalBouts} main-work bouts. Warm-up and cooldown are excluded.</p><ul>{provenance.rows.map((r,index)=><li key={index}>{recommendation[index]?.name}: {r.referenceId?`Gym reference · ${r.segmentKey}`:programSession?"Approved exercise catalog":"External substitution"}. {r.adaptation}{r.substitutionReason&&` Reason: ${r.substitutionReason}`}</li>)}</ul></>}
      {evidence&&<><h4>Verified exercise guidance</h4><p>{evidence.mode === "reviewed_cache" ? "Used reviewed general training guidance from Ravoge’s source library." : evidence.cacheHit ? "Reused evidence previously retrieved for this training context." : "Evidence retrieved for this training context."} Population guidance is not personal medical clearance.</p><ul>{evidence.sources.map(s=><li key={s.id}><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a><p>{s.applicability}</p><p>{evidence.mode === "reviewed_cache" ? "Reviewed" : "Retrieved"} {s.retrievedAt.slice(0, 10)}{s.publishedAt?` · Published ${s.publishedAt}`:" · Publication date not established"}</p><ul>{s.recommendations.map(r=><li key={r}>{r}</li>)}</ul><p>Limitations: {s.limitations.join(" ")}</p></li>)}</ul></>}
      <p role="status">{programFallback ? "Draft generated from the client’s saved training plan, approved exercises and current gym equipment."
        : fallback ? "This archived draft used the previous backup generator." : prescription.engine_version.endsWith("-openai") ? "OpenAI-assisted draft, validated against approved exercises and current gym equipment." : "Deterministic intake-based generation."}</p>
      {snapshot && <><p>Goal: {snapshot.goal.replaceAll("_", " ")}{snapshot.secondaryGoal ? ` · ${snapshot.secondaryGoal.replaceAll("_", " ")}` : ""}. {snapshot.experience} experience · {snapshot.frequency} sessions/week · {snapshot.duration}-minute preference.</p>
        {snapshot.trainingFocus && <p>Client focus: {TRAINING_FOCUS[snapshot.trainingFocus]}.</p>}
        <p>Equipment: {snapshot.equipment.join(", ").replaceAll("_", " ") || "Bodyweight only"}.</p>
        <p>Restrictions: {snapshot.restrictions.tags.join(", ").replaceAll("_", " ") || "No movement exclusions recorded"}. {snapshot.restrictions.hasInjuries || snapshot.restrictions.hasPain || snapshot.restrictions.hasLimitations ? <Link href={`/${role}/clients/${clientId}?tab=intake`}>Review the client’s recorded injuries, pain and limitations before assigning.</Link> : "Check with the client before training."}</p>
        {snapshot.references.length
          ? role === "owner" && <p>Gym workouts used · {snapshot.references.map(reference => reference.title).join("; ")}</p>
          : <p>No compatible gym reference was recorded for this draft.</p>}
        <p>Added movements: {((prescription.generation_context?.addedExerciseIds??[]) as string[]).map(id=>exerciseOptions.find(e=>e.id===id)?.name??'approved exercise').join(', ')||'None'}.</p>
        {snapshot.weightCapabilities?.some(c=>!c.sizesLb?.length) && <p>Some equipment sizes are unlisted. Choose any missing load on the first set.</p>}</>}
    </section>
    </details>
    {role === "coach" && mode !== "now" && (bookingId || !plannedDate) && <details className={styles.operationCard}><summary>Generate another draft</summary><PrepareSessionWorkout clientId={clientId} bookingId={bookingId} replaceDraftId={prescriptionId} /></details>}
    {role === "coach" && plannedDate && plannedTime && !bookingId && <details className={styles.operationCard}><summary>Generate another draft</summary><GeneratePlannedWorkoutForm
      clients={[{ id: clientId, name: client.full_name }]} clientId={clientId} date={plannedDate} time={plannedTime.slice(0, 5)}
      today={localDateInTimeZone(new Date(), organization?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE)}
      timezone={organization?.timezone ?? DEFAULT_ORGANIZATION_TIMEZONE} duration={scheduledDuration === 45 || scheduledDuration === 60 ? scheduledDuration : undefined} replaceDraftId={prescriptionId} /></details>}
    <details className={styles.operationCard}><summary>Advanced: programming details and evidence</summary>
      <p>Source: {prescription.generation_context?.sourceType ?? "global_library"}.</p>
      {snapshot && <><p>Gym-profile version: {snapshot.gymProfile?.version ?? "None"}. Gym references available: {snapshot.knowledgeCounts?.referenceEnabled ?? snapshot.publishedCount ?? 0}.</p>
      <p>Weight context: current weight {canonicalPounds(snapshot.bodyComposition.weightKg)} lb · current muscle {canonicalPounds(snapshot.bodyComposition.skeletalMuscleMassKg)} lb · goal weight {canonicalPounds(snapshot.targets.weightKg)} lb · goal muscle {canonicalPounds(snapshot.targets.skeletalMuscleMassKg)} lb.</p>
      <p>Available equipment weights (lb): {snapshot.weightCapabilities?.map(c=>`${c.type}: ${c.minLb??"unknown"}–${c.maxLb??"unknown"}; exact sizes ${c.sizesLb?.join(", ")||"unknown"}`).join(" · ")||"Not confirmed"}. Facilities: {snapshot.facilities?.map(f=>`${f.type} · ${f.length} ${f.unit}`).join(", ")||"None confirmed"}.</p></>}
      <p>Rules: {prescription.generation_context?.rulesVersion}. Starting weights use saved measurements and results, not AI guesses.</p>
    </details>
  </DashboardShell>;
}
