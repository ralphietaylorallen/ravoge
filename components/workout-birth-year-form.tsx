"use client";

import { useActionState } from "react";
import { confirmWorkoutBirthYear } from "@/app/coach/workout-birth-year-action";
import styles from "./dashboard.module.css";

export function WorkoutBirthYearForm({ clientId }: { clientId: string }) {
  const [state, action, pending] = useActionState(confirmWorkoutBirthYear.bind(null, clientId), { saved: false });
  if (state.saved) return <p role="status">Birth year saved. Select Generate Workout to continue.</p>;
  return <form className={styles.form} action={action} aria-label="Confirm client birth year">
    <label className={styles.field}>Client birth year<input name="birthYear" type="number" required min={new Date().getFullYear() - 110} max={new Date().getFullYear() - 18} /></label>
    <label className={styles.checkboxLabel}><input type="checkbox" name="adultConfirmed" required />I confirmed the client is 18 or older.</label>
    <button className={styles.secondaryAction} disabled={pending}>{pending ? "Saving…" : "Save birth year"}</button>
    {state.error && <p role="alert">{state.error}</p>}
  </form>;
}
