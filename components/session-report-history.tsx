import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SessionScore } from "@/lib/session-report";
import { clientDayLabel, clientWorkoutTitle } from "@/lib/client-display";
import styles from "./session-report.module.css";

export async function SessionReportHistory({ supabase, organizationId, clientId, role }: {
  supabase: SupabaseClient; organizationId: string; clientId: string; role: "client" | "coach" | "owner";
}) {
  const base = role === "client" ? "/client" : `/${role}/clients/${clientId}`;
  const [reports, published] = await Promise.all([
    supabase.from("workout_session_reports").select("workout_assignment_id,workout_date,completed_at,title:source_snapshot->workout->>title,score_snapshot")
      .eq("organization_id", organizationId).eq("client_user_id", clientId).order("workout_date", { ascending: false })
      .order("completed_at", { ascending: false }).limit(200),
    role === "client" ? supabase.from("client_workout_summaries")
      .select("workout_assignment_id,workout_date,completed_at,focus,score")
      .eq("organization_id", organizationId).eq("client_user_id", clientId).order("workout_date", { ascending: false })
      .order("completed_at", { ascending: false }).limit(200) : Promise.resolve({ data: [], error: null }),
  ]);
  const byDay = new Map<string, { id: string; title: string; score: number | null }[]>();
  const entries = [
    ...(reports.data ?? []).map(row => {
      const score = row.score_snapshot as SessionScore | null;
      return { id: row.workout_assignment_id, date: row.workout_date, completed: row.completed_at,
        title: role === "client" ? clientWorkoutTitle(row.title) : row.title ?? "Completed workout",
        score: score?.status === "scored" ? score.value : null };
    }),
    ...(published.data ?? []).map(row => ({ id: row.workout_assignment_id, date: row.workout_date, completed: row.completed_at,
      title: row.focus === "Personal training" ? row.focus : `${row.focus} workout`, score: row.score })),
  ].sort((a, b) => b.date.localeCompare(a.date) || (b.completed ?? "").localeCompare(a.completed ?? "")).slice(0, 200);

  for (const entry of entries) byDay.set(entry.date, [...(byDay.get(entry.date) ?? []), entry]);
  return <section id="workout-history" className={styles.card}>
    <h2 className={styles.sectionTitle}>Completed workout reports</h2>
    <p className={styles.hint}>{role === "client" ? "Open a session to see your results." : "Open a session for the planned and actual results."}</p>
    <Link className={styles.secondary} href={`${base}/progress`}>6-week progress →</Link>
    {(reports.error || published.error) && <p role="alert">Some reports couldn’t be loaded. Reload to try again.</p>}
    {!entries.length && !reports.error && !published.error && <p className={styles.muted}>Your completed sessions will appear here.</p>}
    {[...byDay].map(([date, rows]) => <div key={date}>
      <h3 className={styles.historyDate}><time dateTime={date}>{clientDayLabel(date, { year: "numeric" })}</time></h3>
      <ul className={styles.list}>{rows.map(row => <li key={row.id}><Link className={styles.historyLink} href={`${base}/workouts/${row.id}`}>
        <span><strong>{row.title}</strong><small>Completed · {row.score !== null ? `${row.score}/100` : "No score available"}</small></span>
        <span aria-hidden="true">→</span>
      </Link></li>)}</ul>
    </div>)}
  </section>;
}
