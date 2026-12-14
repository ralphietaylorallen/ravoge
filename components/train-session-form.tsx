"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { WorkoutBirthYearForm } from "./workout-birth-year-form";
import { coachClientIntakeHref } from "@/lib/coach-workday";
import { useRouter } from "next/navigation";
import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";

const questions = ["Energy", "Sleep quality", "Physical comfort / recovery", "Manageable stress", "Readiness to train"];
const scores = [1, 2, 3, 4, 5];

function ReadinessFields({ optional, children }: { optional: boolean; children: ReactNode }) {
  return optional ? <details className={workspace.disclosure}><summary>Add today’s readiness (optional)</summary>{children}</details> : children;
}

export function TrainSessionForm({
  clientId, hasIntake, intakeReviewRequired = false, plannedWorkoutTitle, role = "coach", workoutNow = false, bookingId, workoutId,
}: {
  role?: "owner" | "coach";
  workoutNow?: boolean;
  clientId: string;
  hasIntake: boolean;
  intakeReviewRequired?: boolean;
  plannedWorkoutTitle?: string;
  bookingId?: string;
  workoutId?: string;
}) {
  const router = useRouter();
  const requestId = useRef<string | null>(null);
  const [needsBirthYear, setNeedsBirthYear] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [pain, setPain] = useState("");
  const [comfort, setComfort] = useState("");
  const [reviewRequired, setReviewRequired] = useState(intakeReviewRequired);
  const reviewPain = !!pain.trim() || !!comfort && Number(comfort) <= 2;
  const coach = role === "coach";
  const intakeHref = coach ? coachClientIntakeHref(clientId) : `/owner/clients/${clientId}?tab=intake`;
  const quickGeneration = coach && workoutNow && !bookingId && !workoutId;
  const submitLabel = plannedWorkoutTitle ? "Save Readiness & Open Workout" : "Save Readiness & Generate";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const skipReadiness = quickGeneration && submitter instanceof HTMLButtonElement && submitter.value === "skip";
    if (skipReadiness && reviewPain) {
      setMessage("Save the check-in so today’s discomfort can be reviewed.");
      return;
    }
    if (reviewRequired && form.get("intakeReviewed") !== "on") {
      setMessage("Review the updated intake and confirm its restrictions.");
      return;
    }
    setPending(true);
    setMessage("");
    setManualUrl("");
    setNeedsBirthYear(false);
    if (quickGeneration) requestId.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`/api/${role}/clients/${clientId}/workouts/generate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          readiness: Array.from({ length: questions.length }, (_, i) => Number(form.get(`readiness-${i + 1}`))),
          painNote: pain, painReviewed: form.get("painReviewed") === "on", intakeReviewed: form.get("intakeReviewed") === "on",
          bookingId, workoutId, workoutNow: quickGeneration, skipReadiness, requestId: requestId.current,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        setNeedsBirthYear(result.needsBirthYear === true);
        if (result.requiresIntakeReview) setReviewRequired(true);
        if (quickGeneration && typeof result.manualUrl === "string" && result.manualUrl.startsWith("/coach/plan-workouts?")) setManualUrl(result.manualUrl);
        setMessage(result.error ?? "Workout could not be opened. Try again.");
        return;
      }
      router.push(result.url);
    } catch {
      setMessage("Connection interrupted. Your answers are still here.");
    } finally {
      setPending(false);
    }
  }

  return <section id="train-session" className={`${styles.operationCard} ${workspace.sessionSection}`} aria-labelledby="session-readiness">
    <h2 id="session-readiness">{quickGeneration ? "Generate a Workout" : coach ? "Check readiness" : workoutNow ? "Workout Now" : "Train today"}</h2>
    {plannedWorkoutTitle && <p className={workspace.muted}>Planned workout · {plannedWorkoutTitle}</p>}
    {hasIntake || quickGeneration ? <form className={styles.form} onSubmit={submit} aria-label={quickGeneration ? "Generate workout" : "Train today — five questions"}>
      {quickGeneration && <p className={workspace.muted}>Uses your gym’s loaded workouts, the client’s profile, and your saved edits.</p>}
      {hasIntake && <ReadinessFields optional={quickGeneration}>
        <p className={workspace.muted}>Rate each answer from 1 (low or poor) to 5 (high or good).</p>
        <div className={coach ? workspace.readinessQuestions : styles.formColumns}>
          {questions.map((question, index) => {
            const name = `readiness-${index + 1}`;
            return coach ? <fieldset key={question} className={workspace.readinessField}>
              <legend>{question}</legend>
              <div className={workspace.scale}>{scores.map(score => <label key={score}>
                <input aria-label={`${question} ${score}`} type="radio" name={name} value={score} required
                  onChange={index === 2 ? event => setComfort(event.target.value) : undefined} />
                <span>{score}</span>
              </label>)}</div>
            </fieldset> : <label key={question} className={styles.field}>{question}
              <select name={name} required defaultValue="" onChange={index === 2 ? event => setComfort(event.target.value) : undefined}>
                <option value="">Choose</option>{scores.map(score => <option key={score}>{score}</option>)}
              </select>
            </label>;
          })}
        </div>
        <details><summary>Pain or changes today?</summary><label className={styles.field}>Pain or injury update
          <textarea name="painNote" value={pain} maxLength={1000} onChange={event => setPain(event.target.value)} />
        </label></details>
        {reviewPain && <label className={styles.checkboxLabel}><input type="checkbox" name="painReviewed" required />I reviewed today’s discomfort and updated any needed intake restrictions.</label>}
        {quickGeneration && <button className={workspace.secondaryButton} disabled={pending} type="submit">
          Save Readiness & Generate
        </button>}
      </ReadinessFields>}
      {reviewRequired && <label className={styles.checkboxLabel}><input type="checkbox" name="intakeReviewed" required />I reviewed the updated intake and its restrictions. <Link href={intakeHref}>View intake</Link></label>}
      <button className={coach ? workspace.primaryButton : styles.action} disabled={pending} type="submit" value={quickGeneration ? "skip" : "check-in"} formNoValidate={quickGeneration}>
        {pending ? (plannedWorkoutTitle ? "Opening planned workout…" : "Generating workout…") :
          quickGeneration ? "Generate Workout" : coach ? submitLabel : plannedWorkoutTitle ? "Save readiness & open planned workout" : workoutNow ? "Generate workout for today" : "Generate workout"}
      </button>
      {pending && <p role="status">{plannedWorkoutTitle ? "Saving readiness and opening workout…" : "Generating…"}</p>}
      {message && <p className={styles.notice} role="alert">{message}</p>}
      {manualUrl && <Link className={workspace.secondaryButton} href={manualUrl}>Build a Workout</Link>}
    </form> : <>
      <p className={workspace.muted}>Complete the client’s first intake before training.</p>
      <Link className={workspace.secondaryButton} href={intakeHref}>Open Client Intake</Link>
    </>}
    {coach && needsBirthYear && <WorkoutBirthYearForm clientId={clientId} />}
  </section>;
}
