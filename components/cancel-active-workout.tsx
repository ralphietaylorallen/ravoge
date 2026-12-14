"use client";

import { useActionState, useRef } from "react";
import { useRouter } from "next/navigation";
import { cancelActiveCoachWorkout } from "@/app/client/workout-player-actions";
import type { ExecutionState } from "@/app/coach/workout-actions";
import styles from "./dashboard.module.css";

export function CancelActiveWorkout({ workoutId, returnToToday = false }: { workoutId: string; returnToToday?: boolean }) {
  const confirm = useRef<HTMLDetailsElement>(null);
  const router = useRouter();
  const [state, submit, pending] = useActionState(async (): Promise<ExecutionState> => {
    const result = await cancelActiveCoachWorkout(workoutId);
    if (result.status === "success") {
      if (confirm.current) confirm.current.open = false;
      if (returnToToday) router.replace("/coach");
      router.refresh();
    }
    return result;
  }, { status: "idle" } as ExecutionState);

  return <details ref={confirm} className={styles.accessActions}>
    <summary>Cancel workout</summary>
    <p>End this workout without a score. Recorded sets and the appointment stay on file.</p>
    <form action={submit}>
      <button className={styles.secondaryAction} disabled={pending}>{pending ? "Cancelling…" : "Confirm cancellation"}</button>
      <button className={styles.secondaryAction} type="button" disabled={pending} onClick={() => {
        if (confirm.current) confirm.current.open = false;
      }}>Keep workout</button>
    </form>
    {state.message && <p role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
  </details>;
}
