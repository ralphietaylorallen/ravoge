"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { shiftLocalDate } from "@/lib/timezone";
import { GENERATED_WORKOUT_DURATIONS } from "@/lib/planned-workout-duration";
import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type Result = { date: string; url?: string; error?: string };

export function GenerateWorkoutWeeks({ clientId, today, firstDate, time, duration, preferredDays }: {
  clientId: string; today: string; firstDate: string; time: string; duration?: 45 | 60; preferredDays: string[];
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [rows, setRows] = useState<Result[]>([]);
  const stop = useRef(false);
  const running = useRef(false);

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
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
    running.current = true;
    stop.current = false;
    setPending(true);
    setRows([]);
    const endpoint = `/api/coach/clients/${clientId}/workouts/plan`;
    let paused = false;
    let finished = 0;
    try {
      for (const date of dates) {
        if (stop.current) break;
        setMessage(`Preparing workout ${finished + 1} of ${dates.length} · ${date}`);
        const request = () => fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ date, time: form.get("time"), durationMinutes: Number(form.get("duration")) }),
          signal: AbortSignal.timeout(65_000),
        });
        let response = await request();
        if (response.status === 429) {
          setMessage("Waiting to continue the next workout…");
          for (let elapsed = 0; elapsed < 61 && !stop.current; elapsed++) {
            await new Promise(resolve => window.setTimeout(resolve, 1000));
          }
          if (stop.current) break;
          response = await request();
        }
        const result: { url?: string; error?: string } = await response.json();
        if (!response.ok || !result.url || !result.url.startsWith(`/coach/clients/${clientId}/`)) {
          setRows(previous => [...previous, { date, error: result.error || "This date needs individual review." }]);
          paused = true;
          break;
        }
        setRows(previous => [...previous, { date, url: result.url }]);
        finished++;
      }
      setMessage(paused ? `${finished} saved. Fix the issue below or rerun this batch to resume. Saved drafts reopen in place.`
        : stop.current ? `Stopped after ${finished} saved workouts. Run the same dates to resume.`
          : `${finished} workouts saved. Open each to review and assign.`);
    } catch {
      setMessage(`The connection stopped after ${finished} saved workouts. Run the same dates to resume safely.`);
    } finally {
      setPending(false);
      running.current = false;
    }
  }

  return <details className={workspace.disclosure}>
    <summary>Plan several weeks</summary>
    <form className={styles.form} onSubmit={generate}>
      <p className={workspace.muted}>Generate up to 12 dated workouts from this client’s training plan. Review and assign the saved drafts when ready.</p>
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
        {weekdays.map(day => <label key={day}><input name="day" value={day} type="checkbox" defaultChecked={preferredDays.includes(day)} /> {day.slice(0,3)}</label>)}
      </fieldset>
      <div className={workspace.actionStrip}>
        <button className={workspace.primaryButton} disabled={pending}>{pending ? "Generating…" : "Generate and save drafts"}</button>
        {pending && <button type="button" className={workspace.secondaryButton} onClick={() => { stop.current = true; setMessage("Stopping after the current workout…"); }}>Stop after this workout</button>}
      </div>
      {message && <p role="status">{message}</p>}
      {rows.length > 0 && <ol>{rows.map(row => <li key={row.date}>
        {row.date} · {row.url ? <Link href={row.url}>Open workout</Link> : <span>{row.error}</span>}
      </li>)}</ol>}
    </form>
  </details>;
}
