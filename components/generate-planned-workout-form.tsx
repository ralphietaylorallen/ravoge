"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";

export function GeneratePlannedWorkoutForm({ clients, clientId, date, time, today, timezone, another = false, workoutNow = false }: {
  clients: { id: string; name: string }[]; clientId: string; date: string; time?: string; today: string; timezone: string; another?: boolean; workoutNow?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [selectedClient, setSelectedClient] = useState(clientId);

  function chooseClient(select: HTMLSelectElement) {
    setSelectedClient(select.value);
    setError("");
    const form = new FormData(select.form!);
    const query = new URLSearchParams({ client: select.value, date: String(form.get("date") || date) });
    if (form.get("time")) query.set("time", String(form.get("time")));
    router.push(`/coach/plan-workouts?${query}`, { scroll: false });
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const response = await fetch(`/api/coach/clients/${form.get("clientId")}/workouts/plan`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: form.get("date"), time: form.get("time"), anotherSavedWorkout: another, workoutNow }),
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        setError(result.error ?? "This workout couldn’t be generated. Try again.");
        return;
      }
      router.push(result.url);
    } catch {
      setError("Connection interrupted. Check the client’s plan for a saved draft or try again.");
    } finally { setPending(false); }
  }

  return <section className={another ? undefined : workspace.agenda} id={another ? undefined : "generate-workout"} aria-labelledby={another ? undefined : "generate-planned-heading"}>
    {!another && <>
      <h2 id="generate-planned-heading">Generate Workout</h2>
      <p className={workspace.muted}>Choose who and when. Review the workout, make any changes, and save it to the client’s plan.</p>
    </>}
    <form className={styles.form} onSubmit={generate} aria-label={another ? "Try another saved workout" : "Generate a planned workout"}>
      {another ? <>
        <input name="clientId" type="hidden" value={clientId} />
        <input name="date" type="hidden" value={date} />
        <input name="time" type="hidden" value={time ?? ""} />
      </> : <fieldset className={workspace.generatorFields} disabled={pending}>
        <label className={styles.field}>Client<select name="clientId" value={selectedClient} onChange={event => chooseClient(event.currentTarget)} required>
          {clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select></label>
        <label className={styles.field}>Date<input name="date" type="date" defaultValue={date < today ? today : date} min={today} required /></label>
        <label className={styles.field}>Time<input name="time" type="time" defaultValue={time} required /></label>
      </fieldset>}
      <div className={workspace.actionStrip}><button className={workspace.primaryButton} disabled={pending}>
        {pending ? "Generating…" : another ? "Generate another workout" : "Generate Workout"}
      </button>{!another && <span className={workspace.muted}>Times use {timezone}.</span>}</div>
      {pending && <p role="status">Preparing a draft from your saved workouts and available client information.</p>}
      {error && <p role="alert" className={`${styles.notice} ${styles.error}`}>{error}</p>}
    </form>
  </section>;
}
