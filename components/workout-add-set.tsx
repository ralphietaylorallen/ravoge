"use client";

import { useActionState } from "react";
import { addCoachWorkoutSetAction } from "@/app/client/workout-player-actions";
import styles from "./workout-player.module.css";

export function WorkoutAddSet({ workoutId, exerciseId, exerciseName, sets }: {
  workoutId: string; exerciseId: string; exerciseName: string; sets: { set_number: number }[];
}) {
  const lastSetNumber = Math.max(0, ...sets.map(set => set.set_number));
  const [state, action, pending] = useActionState(() => addCoachWorkoutSetAction(workoutId, exerciseId, lastSetNumber), { status: "idle" });
  if (!lastSetNumber || lastSetNumber >= 100) return null;
  return <form action={action} className={styles.actions}>
    <button type="submit" aria-label={`Add set for ${exerciseName}`} disabled={pending}>{pending ? "Adding…" : "+ Add Set"}</button>
    {state.addedSetId ? <span role="status"><a className={styles.next} href={`#player-set-${state.addedSetId}`} onClick={() => {
      const row = document.getElementById(`player-set-${state.addedSetId}`);
      if (row instanceof HTMLDetailsElement) row.open = true;
    }}>Go to extra set</a></span> : state.message && <p role="status">{state.message}</p>}
  </form>;
}
