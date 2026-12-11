"use client";

import { useActionState } from "react";
import { confirmGenerationSafetyAction } from "@/app/coach/actions";
import styles from "./dashboard.module.css";

export function ReviewTrainingRestrictions({ required = false }: { required?: boolean }) {
  return <label className={styles.checkboxLabel}>
    <input type="checkbox" name="reviewRestrictions" value="yes" required={required} />
    I reviewed this client’s injuries, pain, and limitations and added the movement restrictions needed for training.
  </label>;
}

export function WorkoutGenerationStatus({ clientId, intakeId }: { clientId: string; intakeId: string }) {
  const [state, confirmSafety, confirming] = useActionState(
    confirmGenerationSafetyAction.bind(null, clientId, intakeId), { status: "idle" },
  );
  return <section className={styles.operationCard} id="training-restrictions" aria-labelledby="training-restrictions-heading">
    <h3 id="training-restrictions-heading">Confirm training restrictions</h3>
    <p>Review the saved intake below. Confirm the restrictions to generate a workout, or update the intake if anything changed.</p>
    <form action={confirmSafety} className={styles.form} aria-busy={confirming}>
      <ReviewTrainingRestrictions required />
      <button className={styles.action} disabled={confirming}>{confirming ? "Saving review…" : "Confirm restrictions"}</button>
      {state.message && <p role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
    </form>
  </section>;
}
