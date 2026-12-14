"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { WorkoutBirthYearForm } from "./workout-birth-year-form";
import { GENERATED_WORKOUT_DURATIONS } from "@/lib/planned-workout-duration";
import { coachClientIntakeHref } from "@/lib/coach-workday";
import { useRouter } from "next/navigation";
import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";

export function GeneratePlannedWorkoutForm({ clients, clientId, date, time, today, timezone, duration, another = false, replaceDraftId, workoutNow = false, manualPreference }: {
  clients: { id: string; name: string }[]; clientId: string; date: string; time?: string; today: string; timezone: string; duration?: 45 | 60; another?: boolean; replaceDraftId?: string; workoutNow?: boolean; manualPreference?: number;
}) {
  const compact = another || !!replaceDraftId;
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [connectionInterrupted, setConnectionInterrupted] = useState(false);
  const [error, setError] = useState("");
  const [needsBirthYear, setNeedsBirthYear] = useState(false);
  const [requiresIntakeReview, setRequiresIntakeReview] = useState(false);
  const [selectedClient, setSelectedClient] = useState(clientId);
  const changingClient = selectedClient !== clientId;

  function chooseClient(select: HTMLSelectElement) {
    setSelectedClient(select.value);
    setError("");
    setConnectionInterrupted(false);
    setRequiresIntakeReview(false);
    const form = new FormData(select.form!);
    const query = new URLSearchParams({ client: select.value, date: String(form.get("date") || date) });
    if (form.get("time")) query.set("time", String(form.get("time")));
    router.push(`/coach/plan-workouts?${query}`, { scroll: false });
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || changingClient) return;
    const form = new FormData(event.currentTarget);
    inFlight.current = true;
    setPending(true);
    setError("");
    setConnectionInterrupted(false);
    setRequiresIntakeReview(false);
    try {
      const response = await fetch(`/api/coach/clients/${form.get("clientId")}/workouts/plan`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: form.get("date"), time: form.get("time"), durationMinutes: form.has("durationMinutes") ? Number(form.get("durationMinutes")) : undefined, replaceDraftId, anotherSavedWorkout: another, workoutNow }),
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        setNeedsBirthYear(result.needsBirthYear === true);
        setRequiresIntakeReview(result.requiresIntakeReview === true);
        setError(result.error ?? "This workout couldn’t be generated. Try again.");
        return;
      }
      router.push(result.url);
    } catch {
      setConnectionInterrupted(true);
      setError("Connection interrupted. Retry with these settings to reopen the saved draft.");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <section className={compact ? undefined : workspace.agenda} id={compact ? undefined : "generate-workout"} aria-labelledby={compact ? undefined : "generate-planned-heading"}>
    {!compact && <>
      <h2 id="generate-planned-heading">Generate Workout</h2>
      <p className={workspace.muted}>Choose the client, time, and session length. Booked sessions use the length on the calendar.</p>
      {manualPreference && <p className={workspace.muted}>Intake preference is {manualPreference} minutes. Choose 45 or 60 minutes for automatic generation, or <Link href={`/coach/plan-workouts?client=${clientId}&date=${date}&edit=manual#workout-editor`}>build the workout yourself</Link>.</p>}
    </>}
    <form className={styles.form} onSubmit={generate} aria-label={another ? "Try another saved workout" : "Generate a planned workout"}>
      {compact ? <>
        <input name="clientId" type="hidden" value={clientId} />
        <input name="date" type="hidden" value={date} />
        <input name="time" type="hidden" value={time ?? ""} />
        {(!another || duration) && <input name="durationMinutes" type="hidden" value={duration ?? 60} />}
      </> : <fieldset className={workspace.generatorFields} disabled={pending || changingClient}>
        <label className={styles.field}>Client<select name="clientId" value={selectedClient} onChange={event => chooseClient(event.currentTarget)} required>
          {clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select></label>
        <label className={styles.field}>Date<input name="date" type="date" defaultValue={date < today ? today : date} min={today} required /></label>
        <label className={styles.field}>Time<input name="time" type="time" defaultValue={time} required /></label>
        <label className={styles.field}>Session length<select name="durationMinutes" defaultValue={duration ?? ""} required>
          {!duration && <option value="" disabled>Choose session length</option>}
          {GENERATED_WORKOUT_DURATIONS.map(minutes => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
        </select></label>
      </fieldset>}
      <div className={workspace.actionStrip}><button className={workspace.primaryButton} disabled={pending || changingClient}>
        {changingClient ? "Loading client…" : pending ? "Generating…" : another ? "Try another saved workout" : connectionInterrupted ? "Retry generation" : replaceDraftId ? "Generate Another Draft" : "Generate Workout"}
      </button>{!compact && <span className={workspace.muted}>Times use {timezone}.</span>}</div>
      {pending && <p role="status">Preparing the workout for {clients.find(client => client.id === selectedClient)?.name ?? "this client"}…</p>}
      {error && <p role="alert" className={`${styles.notice} ${styles.error}`}>{error}</p>}
      {requiresIntakeReview && <Link className={workspace.secondaryButton} href={coachClientIntakeHref(selectedClient)}>Open Client Intake</Link>}
    </form>
    {needsBirthYear && <WorkoutBirthYearForm clientId={selectedClient} />}
  </section>;
}
