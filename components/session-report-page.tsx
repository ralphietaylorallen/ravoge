import { notFound } from "next/navigation";
import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { LOG_UUID } from "@/lib/client-logs";
import { loadSessionReport, type SessionReportData } from "@/lib/session-report-data";
import { DashboardShell,dashboardStyles } from "./dashboard-shell";
import { SessionReport } from "./session-report";
import { SendWorkoutScore } from "./send-workout-score";
import workspace from "./coach-workspace.module.css";

export async function SessionReportPage({role,workoutId,clientId}:{role:"client"|"coach"|"owner";workoutId:string;clientId?:string}) {
 const {membership,supabase,userId}=await requireRole(role),target=role==="client"?userId:clientId;
 if(!target||!LOG_UUID.test(target)||!LOG_UUID.test(workoutId))notFound();
 const [{data:actor},{data:org}]=await Promise.all([supabase.from("profiles").select("full_name").eq("id",userId).single(),supabase.from("organizations").select("name").eq("id",membership.organization_id).single()]);
 let data:SessionReportData|null=null,issue="";
 try{data=await loadSessionReport(supabase,membership.organization_id,target,workoutId);}catch(e){issue=e instanceof Error?e.message:"Report unavailable. Your workout results are saved.";}
 if(!data&&!issue)notFound();
 const coached = role === "coach" && data?.source.workout.coach_led === true;
 const score = data?.score.status === "scored" && data.score.components.completion.recordedSets > 0 ? data.score.value : null;
 const { data: publication } = coached
   ? await supabase.from("client_workout_summaries").select("workout_assignment_id").eq("workout_assignment_id",workoutId).maybeSingle()
   : { data: null };
 const back=role==="client"?"/client/profile":`/${role}/clients/${target}?tab=progress`;
 return <DashboardShell compact role={role} gymName={org?.name??"Ravoge gym"} name={actor?.full_name??role}>
  {coached && data && <section className={workspace.coachScore}>
    <h1>Workout complete</h1>
    <p className={workspace.muted}>{data.source.clientName} · {data.source.workout.title}</p>
    <div className={workspace.scoreBox}><p>Workout score</p>
      <strong>{score ?? "Pending"}{score !== null && <small> / 100</small>}</strong>
    </div>
    <p className={workspace.muted}>Workout details saved to coach history.</p>
    <SendWorkoutScore workoutId={workoutId} published={!!publication} />
    <details className={workspace.disclosure}><summary>View recorded workout</summary><SessionReport data={data} role={role} /></details>
  </section>}
  {!coached && (issue?<section className={dashboardStyles.operationCard}><h1>Session report unavailable</h1><p role="alert">{issue}</p><Link href={back}>Return to profile</Link></section>:<SessionReport data={data!} role={role}/>)}
  {role === "coach" && <div className={workspace.actionStrip}><Link className={workspace.primaryButton} href="/coach">Back to Today</Link><Link className={workspace.secondaryButton} href={back}>Client Progress</Link></div>}
 </DashboardShell>;
}
