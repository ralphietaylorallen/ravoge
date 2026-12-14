"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { coachClientIntakeHref } from "@/lib/coach-workday";
import { useRouter } from "next/navigation";
import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";

export function GeneratePlannedWorkoutForm({ clients, clientId, date, time, today, timezone, duration, another = false, regenerate = false, workoutNow = false }: {
  clients: { id: string; name: string }[]; clientId: string; date: string; time?: string; today: string; timezone: string; duration?: 45 | 60; another?: boolean; regenerate?: boolean; workoutNow?: boolean;
}) {
  const compact = another || regenerate;
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [requiresIntakeReview, setRequiresIntakeReview] = useState(false);
  const [selectedClient, setSelectedClient] = useState(clientId);

  function chooseClient(select: HTMLSelectElement) {
    setSelectedClient(select.value);
    setError("");
    setRequiresIntakeReview(false);
    const form = new FormData(select.form!);
    const query = new URLSearchParams({ client: select.value, date: String(form.get("date") || date) });
    if (form.get("time")) query.set("time", String(form.get("time")));
    if (form.get("durationMinutes")) query.set("duration", String(form.get("durationMinutes")));
    router.push(`/coach/plan-workouts?${query}`, { scroll: false });
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    setRequiresIntakeReview(false);
    try {
      const response = await fetch(`/api/coach/clients/${form.get("clientId")}/workouts/plan`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: form.get("date"), time: form.get("time"), durationMinutes: form.has("durationMinutes") ? Number(form.get("durationMinutes")) : undefined, regenerate: !another, anotherSavedWorkout: another, workoutNow }),
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        setRequiresIntakeReview(result.requiresIntakeReview === true);
        setError(result.error ?? "This workout couldn’t be generated. Try again.");
        return;
      }
      router.push(result.url);
    } catch {
      setError("Connection interrupted. Check the client’s plan for a saved draft or try again.");
    } finally { setPending(false); }
  }

  return <section className={compact ? undefined : workspace.agenda} id={compact ? undefined : "generate-workout"} aria-labelledby={compact ? undefined : "generate-planned-heading"}>
    {!compact && <>
      <h2 id="generate-planned-heading">Generate Workout</h2>
      <p className={workspace.muted}>Choose the client, time, and session length. Booked sessions use the length on the calendar.</p>
    </>}
    <form className={styles.form} onSubmit={generate} aria-label={another ? "Try another saved workout" : "Generate a planned workout"}>
      {compact ? <>
        <input name="clientId" type="hidden" value={clientId} />
        <input name="date" type="hidden" value={date} />
        <input name="time" type="hidden" value={time ?? ""} />
        {(!another || duration) && <input name="durationMinutes" type="hidden" value={duration ?? 60} />}
      </> : <fieldset className={workspace.generatorFields} disabled={pending}>
        <label className={styles.field}>Client<select name="clientId" value={selectedClient} onChange={event => chooseClient(event.currentTarget)} required>
          {clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select></label>
        <label className={styles.field}>Date<input name="date" type="date" defaultValue={date < today ? today : date} min={today} required /></label>
        <label className={styles.field}>Time<input name="time" type="time" defaultValue={time} required /></label>
        <label className={styles.field}>Session length<select name="durationMinutes" defaultValue={duration ?? 60}>
          <option value={45}>45 minutes</option><option value={60}>60 minutes</option>
        </select></label>
      </fieldset>}
      <div className={workspace.actionStrip}><button className={workspace.primaryButton} disabled={pending}>
        {pending ? "Generating…" : another ? "Try another saved workout" : regenerate ? "Generate Another Draft" : "Generate Workout"}
      </button>{!compact && <span className={workspace.muted}>Times use {timezone}.</span>}</div>
      {pending && <p role="status">Preparing the draft using the client’s training information and compatible saved workouts.</p>}
      {error && <p role="alert" className={`${styles.notice} ${styles.error}`}>{error}</p>}
      {requiresIntakeReview && <Link className={workspace.secondaryButton} href={coachClientIntakeHref(selectedClient)}>Open Client Intake</Link>}
    </form>
  </section>;
}
