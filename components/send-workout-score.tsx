"use client";

import { useActionState } from "react";
import { sendWorkoutScoreAction, type ExecutionState } from "@/app/coach/workout-actions";
import styles from "./coach-workspace.module.css";

export function SendWorkoutScore({ workoutId, published }: { workoutId: string; published: boolean }) {
  const [state, send, pending] = useActionState<ExecutionState>(async () => sendWorkoutScoreAction(workoutId), { status: "idle" });
  const sent = published || state.status === "success";
  return <form action={send} className={styles.scoreActions}>
    <button className={styles.primaryButton} type="submit" disabled={pending}>
      {pending ? "Sending…" : sent ? "Send score again" : "Send score"}
    </button>
    {state.message ? <p role={state.status === "error" ? "alert" : "status"}>{state.message}</p>
      : <p>{sent ? "Score shared with the client." : "The client will see the score in their profile."}</p>}
  </form>;
}
