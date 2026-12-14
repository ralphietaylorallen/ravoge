import Link from "next/link";
import { randomUUID } from "node:crypto";
import { Logo } from "./logo";
import { ReportIcon } from "./report-icons";
import { ReportPrintButton } from "./report-print-button";
import { RecoveryLog } from "./client-log-forms";
import { isWorkoutCompletionScore,cardioSummary,displayNumber,effortSummary,exerciseVolume,factualRecap,personalComparisons,recordedStatus,reportTargetSummary,sessionVolume,workingSets,type ReportExercise,type ReportSet } from "@/lib/session-report";
import type { SessionReportData } from "@/lib/session-report-data";
import { workoutSectionLabel } from "@/lib/workout-protocol";
import { loadLabel } from "@/lib/weight-units";
import { formatZonedDateTime,localDateInTimeZone,shiftLocalDate } from "@/lib/timezone";
import { clientWorkoutTitle } from "@/lib/client-display";
import { recoverySummary } from "@/lib/client-logs";
import styles from "./session-report.module.css";

function ActualSet({exercise,set,timezone}:{exercise:ReportExercise;set:ReportSet;timezone:string}) {
 const p=exercise.prescription_details,measurement=p?.measurement??exercise.exercise_library?.measurement??"reps",status=recordedStatus(set);
 const value=measurement==="time"?displayNumber(set.actual_work_seconds,"sec"):measurement==="distance"?displayNumber(set.actual_distance,p?.distanceUnit??""):displayNumber(set.actual_reps,"reps");
 const label=status==="complete"?"Complete":status==="modified"?"Adjusted":status==="missed"?"Missed":"Not recorded";
 const prescribed=measurement==="time"?displayNumber(p?.workSeconds??null,"sec"):measurement==="distance"?displayNumber(p?.distance??null,p?.distanceUnit??""):displayNumber(set.prescribed_reps,"reps");
 const loadBasisKnown=["total","each_hand","added","sled"].includes(exercise.load_prescription?.semantics??"");
 return <li className={styles.setRow}><span>{set.coach_added?"Extra set":p?.format==="emom"?"Visit":p?.format==="amrap"?"Entry":"Set"} {set.set_number}</span><div>{value}{set.actual_load!==null&&(measurement==="reps"||loadBasisKnown)&&<> · {loadLabel(set.actual_load,set.actual_load_unit)}{exercise.load_prescription?.semantics==="each_hand"?" per hand":""}</>}
  {measurement!=="reps"&&!loadBasisKnown&&set.actual_load!==null&&<small>Recorded load: {loadLabel(set.actual_load,set.actual_load_unit)} · basis not recorded</small>}
  {measurement==="distance"&&set.actual_work_seconds!==null&&<small>{displayNumber(set.actual_work_seconds,"sec")} recorded</small>}
  <small>Prescribed: {prescribed}{set.prescribed_load!==null?` · ${loadLabel(set.prescribed_load,set.prescribed_load_unit)}`:""}{p?.perSide?" each side":""}</small></div>
  <span className={styles.status} data-result={status}>{label}</span>
  {(set.actual_rpe!==null||set.failure_notes||set.pain_reported||set.performed_library_exercise_id)&&<div className={styles.setDetails}>
   {set.actual_rpe!==null&&<span>Recorded effort: RPE {set.actual_rpe}{p?.targetRpe?` · target ${p.targetRpe}`:""}. </span>}
   {set.pain_reported&&<span>Pain reported. </span>}{set.performed_library_exercise_id&&<span>Coach-approved substitute recorded. </span>}
   {set.failure_notes&&<span>{set.failure_notes}</span>}{status==="modified"&&set.completed_at&&<small>Adjustment recorded {formatZonedDateTime(set.completed_at,timezone)}</small>}
  </div>}
 </li>;
}
export function SessionReport({data,role}:{data:SessionReportData;role:"client"|"coach"|"owner"}) {
 const { source: facts, score } = data;
 const w = facts.workout;
 const completionScore = isWorkoutCompletionScore(score.version);
 const saved = score.components.completion;
 const working = completionScore
   ? { total: saved.eligibleSets, complete: saved.complete, modified: saved.modified, missed: saved.missed,
       unrecorded: Math.max(0, saved.eligibleSets - saved.recordedSets), unclassified: 0 }
   : workingSets(facts);
 const volume = sessionVolume(facts), effort = effortSummary(facts), cardio = cardioSummary(facts), comparisons = personalComparisons(facts,data.previous);
 const date=w.completed_at?localDateInTimeZone(w.completed_at,facts.timezone):w.scheduled_date;
 const profilePath=role==="client"?"/client/profile":`/${role}/clients/${w.client_user_id}?tab=progress`;
 const bookPath=role==="client"?"/client/book":`/${role}/clients/${w.client_user_id}/book`;
 const value=score?.status==="scored"&&typeof score.value==="number"&&score.value>=0&&score.value<=score.maximum?score.value:null;
 const recordedReps=facts.exercises.filter(e=>(e.prescription_details?.measurement??e.exercise_library?.measurement??"reps")==="reps").flatMap(e=>e.workout_sets.filter(s=>["complete","modified"].includes(recordedStatus(s))&&s.actual_reps!==null).map(s=>s.actual_reps!));
 const third=volume.value!==null?{value:displayNumber(volume.value,"lb"),label:"Recorded lifting volume",hint:`${volume.covered} set${volume.covered===1?"":"s"} with known external load and repetition convention.`}
  :cardio.length?{value:cardio.map(c=>c.distanceSets?displayNumber(c.distance,c.unit):displayNumber(c.seconds,"sec")).join(" · "),label:"Recorded cardio",hint:"Actual distances/times only. No invented repetitions or calories."}
  :{value:recordedReps.length?displayNumber(recordedReps.reduce((a,b)=>a+b,0),"reps"):"Not recorded",label:"Repetitions logged",hint:"Lifting volume is unavailable for unknown loads, bands or ambiguous per-side results."};
 const week=data.week,weekBookings=week?.bookings.filter(b=>b.status!=="cancelled")??[],attended=weekBookings.filter(b=>b.status==="completed").length;
 const completedDays=new Set(week?.completed.map(c=>c.date)??[]);
 return <article className={styles.report} aria-label="Completed workout report">
  <header className={styles.header}><div className={styles.brand}><Logo compact/><span>RAVOGE / {facts.gymName}</span></div><h1>Session complete</h1><p>{facts.clientName} · {role === "client" ? clientWorkoutTitle(w.title) : w.title}</p><p className={styles.date}>{w.scheduled_date} · {facts.timezone}{w.completed_at&&localDateInTimeZone(w.completed_at,facts.timezone)!==w.scheduled_date?` · completed ${localDateInTimeZone(w.completed_at,facts.timezone)}`:""}</p></header>
  {data.archivePending&&<p className={styles.message} role="status">Report archiving is pending. These factual results are saved; refresh to retry the archive.</p>}
  <section className={`${styles.card} ${styles.scoreCard}`} aria-label={completionScore ? "Workout completion score" : "Session execution score"}>
   <div className={styles.ring}><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52"/>{value!==null&&<circle className={styles.arc} cx="60" cy="60" r="52" pathLength="100" strokeDasharray={`${value} ${100-value}`}/>}</svg>
    <div className={styles.ringText}><strong>{value ?? "—"}</strong>{value !== null && <span>/100</span>}<small>{completionScore ? "Workout completion score" : "Session execution score"}</small></div></div>
   <div className={styles.scoreMessage}><h2>{value !== null ? "Session recorded" : completionScore ? "Workout saved" : "Score pending"}</h2>
    <p className={styles.muted}>{completionScore ? score.reason : value === null ? "Your workout results are saved. No numeric score is available for this report." : score.reason}</p>
    <details className={styles.scoreDetails}><summary>About this score</summary>
     {completionScore ? <p>{saved.complete} of {saved.eligibleSets} planned working sets completed as prescribed. {saved.recordedSets} sets recorded.</p> : <>
      <p>Completion 50% · recorded effort 30% · comparable personal performance 20%. Initial maximum is 99.</p>
      <p>{effort.recorded} of {effort.total} performed working sets have recorded RPE.</p>
     </>}
    </details></div>
  </section>
  <section className={styles.tiles} aria-label="Session summary">
   <div className={`${styles.card} ${styles.tile}`}><ReportIcon kind="time" className={styles.icon}/><div><strong>{displayNumber(w.execution_duration_minutes,"min")}</strong><span>Session time</span><p className={styles.hint}>Recorded duration; never estimated from this page.</p></div></div>
   <div className={`${styles.card} ${styles.tile}`}><ReportIcon kind="sets" className={styles.icon}/><div><strong>{working.total?`${working.complete} / ${working.total}`:working.unclassified?"Not classified":"No working sets"}</strong><span>Working sets completed</span><p className={styles.hint}>{working.modified} adjusted · {working.missed} missed · {working.unrecorded} unrecorded{working.unclassified?` · ${working.unclassified} unclassified`:""}. Warm-up/cooldown excluded.</p></div></div>
   <div className={`${styles.card} ${styles.tile}`}><ReportIcon kind={volume.value!==null?"weight":"cardio"} className={styles.icon}/><div><strong>{third.value}</strong><span>{third.label}</span><p className={styles.hint}>{third.hint}</p></div></div>
   {(!completionScore || effort.recorded > 0) && <div className={`${styles.card} ${styles.tile}`}><ReportIcon kind="effort" className={styles.icon}/><div><strong>{effort.average===null?"Not recorded":`${displayNumber(effort.average)} / 10`}</strong><span>Recorded effort · RPE</span><p className={styles.hint}>{effort.compared?`${effort.compared} matched targets; average recorded-minus-target ${displayNumber(effort.averageDeviation)} RPE.`:"No complete recorded/prescribed effort comparison."}</p></div></div>}
  </section>
  <h2 className={styles.sectionTitle}>Your workout</h2><ol className={styles.exercises}>{[...facts.exercises].sort((a,b)=>a.sort_order-b.sort_order).map(e=>{const v=exerciseVolume(e);return <li className={`${styles.card} ${styles.exercise}`} key={e.id}><ReportIcon kind={(e.prescription_details?.measurement??e.exercise_library?.measurement??"reps")==="reps"?"weight":"cardio"} className={styles.icon}/><div className={styles.exerciseBody}><h3>{e.exercise_name}</h3>{role !== "client" && e.prescription_details && <p className={styles.hint}>{workoutSectionLabel(e.prescription_details)}</p>}<p className={styles.hint}>{reportTargetSummary(e)}{e.load_prescription?.semantics==="each_hand"?" · load per hand":""}</p>{e.prescription_details?.format==="amrap"&&<p className={styles.hint}>Block: {displayNumber(e.prescription_details.blockDurationSeconds,"sec")}. Actual rounds: Not recorded.</p>}
   {e.workout_sets.length?<ol className={styles.setList}>{[...e.workout_sets].sort((a,b)=>a.set_number-b.set_number).map(s=><ActualSet exercise={e} set={s} timezone={facts.timezone} key={s.id}/>)}</ol>:<p className={styles.muted}>Actual set/interval results not recorded.</p>}
   {e.notes&&<p className={styles.hint}>Prescription note: {e.notes}</p>}
   <p className={styles.exerciseFooter}>{v.value===null?"Lifting volume: Not recorded or not applicable.":<><strong>{displayNumber(v.value,"lb")}</strong> recorded volume{e.load_prescription?.semantics==="each_hand"?" · both dumbbells":""} · {v.covered}/{v.eligible} performed sets with known volume</>}</p></div></li>;})}</ol>
  {!facts.exercises.length&&<p className={`${styles.card} ${styles.muted}`}>Exercise details were not recorded for this historical session.</p>}
  <section className={`${styles.card} ${styles.note}`}><h3>Personal progress</h3>{comparisons.length?<div className={styles.comparisons}>{comparisons.map(c=><div className={styles.comparison} key={c.exercise+c.metric}><strong>{c.exercise}</strong><p>{c.metric}: {c.change>=0?"+":""}{displayNumber(c.change)}% · {displayNumber(c.previous,c.unit)} → {displayNumber(c.current,c.unit)}</p><p className={styles.hint}>Compared with {c.previousDate}. {c.basis}</p></div>)}</div>:<><p>{data.historyUnavailable?"Comparison unavailable":"Building your baseline"}</p><p className={styles.hint}>{data.historyUnavailable?"Previous results could not be checked. Reload to retry.":"No previous fully comparable result is available. Different protocols and ambiguous loads are not combined."}</p></>}</section>
  <section className={`${styles.card} ${styles.note}`}><h3>Coach recap</h3><p>{w.execution_coach_notes??factualRecap(facts)}</p><p className={styles.hint}>{w.execution_coach_notes?`Saved Coach notes${facts.coachName?` · ${facts.coachName}`:""}`:"Factual summary of recorded outcomes · not AI-generated"}</p>{w.client_feedback&&<><h3>Your feedback</h3><p>{w.client_feedback}</p></>}</section>
  <h2 className={styles.sectionTitle}>Your next steps</h2><section className={`${styles.card} ${styles.exercise}`}><ReportIcon kind="supplements" className={styles.icon}/><div className={styles.note}><h3>Optional supplement guidance</h3><p>No reviewed supplement recommendation is saved with this session.</p><p className={styles.hint}>Supplements are optional and do not affect your score. No dose is inferred from your workout.</p></div></section>
  <h2 className={styles.sectionTitle}>Recovery</h2>{role==="client"?(data.recoveryUnavailable?<p className={styles.message} role="alert">Recovery could not be loaded. Refresh before adding or editing an entry.</p>:<RecoveryLog date={date} workoutId={w.id} entries={data.recovery} timezone={facts.timezone} newIds={{sauna:randomUUID(),cold_plunge:randomUUID()}}/>):<section className={`${styles.card} ${styles.note}`} aria-label="Workout recovery"><h3>Recorded recovery</h3>{data.recoveryUnavailable?<p role="alert">Recovery could not be loaded.</p>:data.recovery.length?data.recovery.map(r=><p key={r.id}>{recoverySummary(r)} · {r.log_date}{r.occurred_at?` · ${formatZonedDateTime(r.occurred_at,facts.timezone)}`:" · time not recorded"}{r.felt_after?` · Reported: ${r.felt_after}`:""}{r.notes?` · ${r.notes}`:""}</p>):<p className={styles.muted}>Not recorded</p>}<p className={styles.hint}>Recovery is optional and never increases the score.</p></section>}
  <section className={`${styles.card} ${styles.note}`}><h3>{week?`Week of ${week.start}`:"Weekly consistency"}</h3>{week?<><p>{week.completed.length} workouts completed · {attended} of {weekBookings.length} non-cancelled booked sessions marked attended</p><p className={styles.hint}>Workout completion and booked attendance are separate records; they are not assumed to be the same session.</p><ol className={styles.days}>{Array.from({length:7},(_,i)=>{const d=shiftLocalDate(week.start,i)!;return <li key={d}><span className={styles.dayMarker} data-complete={completedDays.has(d)}>{completedDays.has(d)?"✓":"—"}</span><time dateTime={d}>{new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US",{weekday:"short",timeZone:"UTC"})}</time></li>;})}</ol></>:<p className={styles.muted}>Scheduled/completed weekly records could not be loaded.</p>}</section>
  <div className={styles.actions}><Link href={`${profilePath}#workout-history`} className={styles.primary}>Back to workout history</Link><Link href={bookPath} className={styles.primary}><ReportIcon kind="calendar" className={styles.icon}/>Book next session</Link><ReportPrintButton/></div>
 </article>;
}
