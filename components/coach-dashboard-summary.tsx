import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { localDateInTimeZone, localDateStartIso, shiftLocalDate } from "@/lib/timezone";
import styles from "./coach-workspace.module.css";

type Client = { id: string; full_name: string; preferred_name: string | null };

export async function CoachDashboardSummary({ supabase, organizationId, userId, timezone, clients, clientError }: {
  supabase: SupabaseClient; organizationId: string; userId: string; timezone: string; clients: Client[];
  clientError: boolean;
}) {
  const today = localDateInTimeZone(new Date(), timezone);
  const start = localDateStartIso(today, timezone)!;
  const end = localDateStartIso(shiftLocalDate(today, 1)!, timezone)!;
  const { data: bookings, error } = await supabase.from("bookings")
    .select("id,client_user_id,starts_at,ends_at,status,session_type")
    .eq("organization_id", organizationId).eq("coach_user_id", userId)
    .gte("starts_at", start).lt("starts_at", end).neq("status", "cancelled").order("starts_at");
  const names = new Map(clients.map(client => [client.id, client.preferred_name || client.full_name]));
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });

  return <div className={styles.today}>
    <header className={styles.workdayHeading}><h1>Today</h1></header>
    <div className={styles.todayActions}>
      <Link className={styles.primaryButton} href="/coach/workout-now">Workout Now</Link>
      <Link className={styles.secondaryButton} href="/coach/availability">Set Availability</Link>
    </div>
    <section aria-labelledby="coach-agenda-heading" className={styles.todaySchedule}>
      <h2 id="coach-agenda-heading">Today’s schedule</h2>
      {error ? <p role="alert" className={styles.todayEmpty}>Today’s schedule couldn’t be loaded. <Link href="/coach">Try again</Link></p>
        : bookings?.length ? <ul className={styles.agendaList}>{bookings.map(booking => <li key={booking.id}>
          <Link className={styles.agendaRow} href={`/coach/clients/${booking.client_user_id}/sessions/${booking.id}`}>
            <span className={styles.agendaTime}>{time.formatRange(new Date(booking.starts_at), new Date(booking.ends_at))}</span>
            <span className={styles.rowDetails}><strong>{names.get(booking.client_user_id) ?? "Client"}</strong><small>{booking.session_type}</small></span>
            <span className={styles.rowAction}>{booking.status.replaceAll("_", " ")}</span>
          </Link>
        </li>)}</ul> : <p className={styles.todayEmpty}>None</p>}
      {clientError && <p role="alert" className={styles.muted}>Client names couldn’t be loaded.</p>}
    </section>
  </div>;
}
