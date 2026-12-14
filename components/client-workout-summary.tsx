import Link from "next/link";
import { clientDayLabel } from "@/lib/client-display";
import { displayNumber } from "@/lib/session-report";
import styles from "./coach-workspace.module.css";

export type PublishedWorkoutSummary = {
  workout_assignment_id: string;
  workout_date: string;
  completed_at: string | null;
  focus: string;
  score: number | null;
  weight_lifted_lb: number | null;
  sets_logged: number;
  duration_minutes: number | null;
  planned_minutes: number | null;
};

export function ClientWorkoutSummary({ summary, history }: { summary: PublishedWorkoutSummary; history: PublishedWorkoutSummary[] }) {
  const chart = [...history].reverse().concat(summary).flatMap(workout => workout.weight_lifted_lb === null ? [] : [{
    ...workout, weight: workout.weight_lifted_lb,
  }]);
  const maxWeight = Math.max(1, ...chart.map(workout => workout.weight));
  return <article className={styles.clientResult}>
    <header className={styles.workdayHeading}><div>
      <h1>Workout complete</h1>
      <p className={styles.muted}>{summary.focus} · {clientDayLabel(summary.workout_date)}</p>
    </div></header>
    <div className={styles.scoreBox}>
      <p>Workout score</p><strong>{summary.score ?? "Pending"}{summary.score !== null && <small> / 100</small>}</strong>
    </div>
    <dl className={styles.resultStats}>
      <div><dt>Total weight lifted</dt><dd>{displayNumber(summary.weight_lifted_lb, "lb")}</dd></div>
      <div><dt>Sets logged</dt><dd>{summary.sets_logged}</dd></div>
      <div><dt>Workout time</dt><dd>{displayNumber(summary.duration_minutes, "min")}</dd></div>
    </dl>
    <section className={styles.resultChart} aria-labelledby="recent-workouts">
      <h2 id="recent-workouts">Recent {summary.focus.toLowerCase()} sessions</h2>
      {chart.length > 1 ? <ul>{chart.map((workout, index) => <li key={workout.workout_assignment_id}>
        <span>{displayNumber(workout.weight, "lb")}</span>
        <span className={styles.resultBar} aria-hidden="true" data-current={index === chart.length - 1 ? true : undefined}
          style={{ height: `${Math.max(3, (workout.weight / maxWeight) * 62)}px` }} />
        <time dateTime={workout.workout_date}>{clientDayLabel(workout.workout_date)}</time>
      </li>)}</ul> : <p className={styles.muted}>A chart will appear when there are two comparable sessions with recorded weights.</p>}
    </section>
    <Link className={styles.primaryButton} href="/client/profile">Back to profile</Link>
  </article>;
}
