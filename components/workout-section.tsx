import type { ReactNode } from "react";
import styles from "./coach-workspace.module.css";

export function WorkoutSection({ label, count, minutes, children, open, onToggle }: {
  label: string;
  count: number;
  minutes: number;
  children: ReactNode;
  open?: boolean;
  onToggle?: () => void;
}) {
  return <details className={styles.previewBlock} open={open}>
    <summary onClick={onToggle && (event => { event.preventDefault(); onToggle(); })}>
      <span>{label}<small>{count} {count === 1 ? "exercise" : "exercises"} · {minutes} min</small></span>
      <span aria-hidden="true">⌄</span>
    </summary>
    {children}
  </details>;
}
