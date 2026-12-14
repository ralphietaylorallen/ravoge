"use client";
import { useState } from "react";
import Link from "next/link";
import { WorkoutBirthYearForm } from "./workout-birth-year-form";
import { coachClientIntakeHref } from "@/lib/coach-workday";
import { useRouter } from "next/navigation";
import styles from "./dashboard.module.css";

export function PrepareSessionWorkout({ clientId, bookingId, replaceDraftId }: { clientId: string; bookingId?: string; replaceDraftId?: string }) {
  const router = useRouter();
  const [pending,setPending] = useState(false);
  const [error,setError] = useState("");
  const [needsBirthYear, setNeedsBirthYear] = useState(false);
  const [requiresIntakeReview, setRequiresIntakeReview] = useState(false);
  async function generate() {
    if (pending) return;
    setPending(true); setError(""); setRequiresIntakeReview(false);
    try {
      const endpoint = bookingId ? `sessions/${bookingId}/workout` : "workouts/generate";
      const response = await fetch(`/api/coach/clients/${clientId}/${endpoint}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ regenerate: !!replaceDraftId, replaceDraftId }),
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        setNeedsBirthYear(result.needsBirthYear === true);
        setRequiresIntakeReview(result.requiresIntakeReview === true);
        setError(result.error || "The workout draft could not be prepared. Try again.");
        return;
      }
      router.push(bookingId && result.url.includes("/prescriptions/") ? `${result.url}${result.url.includes("?") ? "&" : "?"}mode=prepare` : result.url);
    } catch { setError("Connection interrupted. Reopen this session to check for a saved draft before trying again."); }
    finally { setPending(false); }
  }
  return <div className={styles.form}>
    {!replaceDraftId && <p className={styles.formHint}>Generate from the client’s intake, goals, equipment, and training history. Then review and save the workout for this appointment.</p>}
    <button type="button" className={styles.action} disabled={pending} onClick={() => void generate()}>{pending ? "Generating…" : replaceDraftId ? "Generate Another Draft" : "Generate Workout"}</button>
    {pending && <p role="status">Preparing this session’s workout. This can take up to a minute.</p>}
    {error && <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p>}
    {needsBirthYear && <WorkoutBirthYearForm clientId={clientId} />}
    {requiresIntakeReview && <Link className={styles.secondaryAction} href={coachClientIntakeHref(clientId)}>Open Client Intake</Link>}
  </div>;
}
