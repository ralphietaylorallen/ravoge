import Link from "next/link";
import { coachClientIntakeHref } from "@/lib/coach-workday";
import styles from "./coach-workspace.module.css";

export function CoachClientActions({ clientId, hasIntake, workoutHref, workoutLabel = "Workout Now" }: {
  clientId: string; hasIntake: boolean; workoutHref: string; workoutLabel?: string;
}) {
  const client = `/coach/clients/${clientId}`;
  return <nav id="train-session" aria-label="Client coaching actions" className={styles.clientActions}>
    <div className={styles.actionStrip}>
      <Link className={hasIntake ? styles.secondaryButton : styles.primaryButton} href={coachClientIntakeHref(clientId)}>{hasIntake ? "Update Intake" : "Fill Out Intake"}</Link>
      <Link className={hasIntake ? styles.primaryButton : styles.secondaryButton} href={workoutHref}>{workoutLabel} <span aria-hidden="true">→</span></Link>
      <Link className={styles.secondaryButton} href={`/coach/plan-workouts?client=${clientId}`}>Plan</Link>
      <Link className={styles.secondaryButton} href={`${client}/book`}>Book a Session</Link>
    </div>
  </nav>;
}
