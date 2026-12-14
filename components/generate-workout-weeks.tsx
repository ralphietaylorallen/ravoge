"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { coachClientIntakeHref } from "@/lib/coach-workday";
import { shiftLocalDate } from "@/lib/timezone";
import { GENERATED_WORKOUT_DURATIONS } from "@/lib/planned-workout-duration";
import { WorkoutBirthYearForm } from "./workout-birth-year-form";
import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type PlannedDate = {
  session_date: string;
  status: "pending" | "running" | "saved" | "failed";
  prescription_id: string | null;
  workout_id: string | null;
  failure_code: string | null;
};
type Batch = { id: string; paused: boolean; workout_plan_dates: PlannedDate[] };

const failures: Record<string, string> = {
  birth_year: "Confirm the client’s birth year to continue.",
  intake_review: "Review this client’s updated restrictions to continue.",
  intake_missing: "Save this client’s intake to continue.",
  rate_limit: "Wait a minute, then resume this plan.",
  generation: "Open the date in Plan Workouts for details, then resume this plan.",
  request_unavailable: "Ravoge couldn’t reach the generator. Resume to retry this date.",
};

export function GenerateWorkoutWeeks({ clientId, today, firstDate, time, duration, preferredDays }: {
  clientId: string; today: string; firstDate: string; time: string; duration?: 45 | 60; preferredDays: string[];
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [batch, setBatch] = useState<Batch | null>(null);
  const endpoint = `/api/coach/clients/${clientId}/workout-batches`;
  const rows = batch?.workout_plan_dates ?? [];
  const saved = rows.filter(row => row.status === "saved").length;
  const incomplete = rows.length > saved;
  const selectedBatch = batch?.id;
  const paused = batch?.paused;

  useEffect(() => {
    if (pending || selectedBatch && (!incomplete || paused)) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch(selectedBatch ? `${endpoint}?batch=${selectedBatch}` : endpoint, { signal: controller.signal });
        if (response.ok && !controller.signal.aborted) setBatch((await response.json()).batch);
      } catch { /* Keep the last confirmed progress during a connection interruption. */ }
    }
    void refresh();
    if (!selectedBatch) return () => controller.abort();
    const timer = window.setInterval(refresh, 2500);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [endpoint, incomplete, paused, pending, selectedBatch]);

  async function update(input: Record<string, unknown>) {
    if (pending) return;
    setPending(true);
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      });
      const result = await response.json();
      if (result.batch) setBatch(result.batch);
      if (!response.ok) setMessage(result.error ?? "The plan could not be updated. Reload to check progress.");
    } catch {
      setMessage("Connection interrupted. Reload to check saved progress.");
    } finally {
      setPending(false);
    }
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const start = String(form.get("start"));
    const weeks = Number(form.get("weeks"));
    const days = new Set(form.getAll("day"));
    const dates = Array.from({ length: weeks * 7 }, (_, offset) => shiftLocalDate(start, offset)!)
      .filter(date => date >= today && days.has(weekdays[new Date(`${date}T12:00:00Z`).getUTCDay()]));
    if (!dates.length || dates.length > 12) {
      setMessage("Choose training days and up to 12 sessions per batch.");
      return;
    }
    void update({ action: "start", dates, time: form.get("time"), durationMinutes: Number(form.get("duration")) });
  }

  return <details className={workspace.disclosure} open={batch ? true : undefined}>
    <summary>Plan several weeks</summary>
    <form className={styles.form} onSubmit={generate}>
      <p className={workspace.muted}>Generate up to 12 dated drafts in the background. Open each draft to review and assign it.</p>
      <fieldset className={workspace.generatorFields} disabled={pending}>
        <label className={styles.field}>Start date<input name="start" type="date" min={today} defaultValue={firstDate < today ? today : firstDate} required /></label>
        <label className={styles.field}>Weeks<select name="weeks" defaultValue="2"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
        <label className={styles.field}>Training time<input name="time" type="time" defaultValue={time} required /></label>
        <label className={styles.field}>Session length<select name="duration" defaultValue={duration ?? ""} required>
          {!duration && <option value="" disabled>Choose length</option>}
          {GENERATED_WORKOUT_DURATIONS.map(minutes => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
        </select></label>
      </fieldset>
      <fieldset disabled={pending} className={workspace.actionStrip}><legend>Training days</legend>
        {weekdays.map(day => <label key={day}><input name="day" type="checkbox" value={day} defaultChecked={preferredDays.includes(day)} /> {day.slice(0,3)}</label>)}
      </fieldset>
      <button className={workspace.primaryButton} disabled={pending}>{pending ? "Updating plan…" : "Generate and save drafts"}</button>
    </form>
    {message && <p role="alert">{message}</p>}
    {batch && <section aria-label="Saved workout plan">
      <p role="status">{saved} of {rows.length} workouts saved{incomplete ? batch.paused ? " · Paused" : " · Background plan" : " · Ready to review"}</p>
      {incomplete && <div className={workspace.actionStrip}>
        <button className={workspace.secondaryButton} type="button" disabled={pending}
          onClick={() => void update({ action: batch.paused ? "resume" : "pause", batchId: batch.id })}>
          {batch.paused ? "Resume plan" : "Pause after current workout"}
        </button>
        {!batch.paused && <button className={workspace.secondaryButton} type="button" disabled={pending}
          onClick={() => void update({ action: "resume", batchId: batch.id })}>Resume if interrupted</button>}
      </div>}
      <ol>{rows.map(row => <li key={row.session_date}>{row.session_date} · {row.workout_id
        ? <Link href={`/coach/clients/${clientId}/workouts/${row.workout_id}`}>Open workout</Link>
        : row.prescription_id ? <Link href={`/coach/clients/${clientId}/prescriptions/${row.prescription_id}?mode=plan`}>Review draft</Link>
        : row.failure_code ? failures[row.failure_code] ?? "This date needs review."
        : row.status === "running" ? "Generating" : "Queued"}</li>)}</ol>
      {rows.some(row => row.failure_code === "birth_year") && <WorkoutBirthYearForm clientId={clientId} />}
      {rows.some(row => row.failure_code === "intake_missing" || row.failure_code === "intake_review") &&
        <Link href={coachClientIntakeHref(clientId)}>Open client intake</Link>}
      {rows.some(row => row.failure_code === "generation") &&
        <Link href={`/coach/plan-workouts?client=${clientId}&date=${rows.find(row => row.failure_code === "generation")?.session_date}#generate-workout`}>Review the date</Link>}
    </section>}
  </details>;
}
