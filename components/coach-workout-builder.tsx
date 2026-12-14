"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  STRENGTH_FOCUS, WORKOUT_SECTIONS, defaultWorkoutOptions, validateWorkoutBuildOptions, workoutBuildHref,
  type StrengthFocus, type WorkoutBuildOptions, type WorkoutSection,
} from "@/lib/workout-build-options";
import { WorkoutBirthYearForm } from "./workout-birth-year-form";
import styles from "./coach-workspace.module.css";

export function CoachWorkoutBuilder({ clientId, name, goal, duration, needsReview, hasIntake, intakeHref, defaults }: {
  clientId: string;
  name: string;
  goal?: string | null;
  duration?: number | null;
  needsReview: boolean;
  hasIntake: boolean;
  intakeHref: string;
  defaults?: WorkoutBuildOptions | null;
}) {
  const router = useRouter();
  const [options, setOptions] = useState(() => defaults ?? defaultWorkoutOptions(goal, duration));
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState(needsReview);
  const [error, setError] = useState("");
  const [needsBirthYear, setNeedsBirthYear] = useState(false);
  const inFlight = useRef(false);

  function update(next: WorkoutBuildOptions) {
    setOptions(next);
    window.history.replaceState(null, "", workoutBuildHref(clientId, next));
  }

  function setType(type: WorkoutBuildOptions["type"]) {
    update({
      ...options, type, focus: type === "cardio" ? null : "full_body",
      sections: defaultWorkoutOptions(type === "cardio" ? "conditioning" : null).sections,
    });
  }

  function toggle(section: WorkoutSection) {
    update({
      ...options,
      sections: options.sections.includes(section)
        ? options.sections.filter(item => item !== section)
        : [...options.sections, section],
    });
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const build = validateWorkoutBuildOptions(options);
    if (!build) {
      setError(options.sections.length < 3 || options.sections.length > 5
        ? "Choose 3–5 sections."
        : `Include ${options.type === "cardio" ? "Conditioning" : "Strength"} for this workout type.`);
      return;
    }
    const intakeReviewed = new FormData(event.currentTarget).get("intakeReviewed") === "yes";
    // Retain the request key across reload/back and network retries for the same setup.
    const sorted = { ...build, sections: Object.keys(WORKOUT_SECTIONS).filter(section => build.sections.includes(section as WorkoutSection)) };
    const storageKey = `ravoge.workout-build.${clientId}`;
    const signature = JSON.stringify(sorted);
    let requestId = crypto.randomUUID();
    try {
      const previous = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (previous?.signature === signature && typeof previous.requestId === "string" && Date.now() - previous.time < 15 * 60_000) requestId = previous.requestId;
      sessionStorage.setItem(storageKey, JSON.stringify({ signature, requestId, time: Date.now() }));
    } catch {
      // Generation still works when browser storage is unavailable.
    }
    inFlight.current = true;
    setPending(true);
    setError("");
    setNeedsBirthYear(false);
    let navigating = false;
    try {
      const response = await fetch(`/api/coach/clients/${clientId}/workouts/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workoutNow: true, skipReadiness: true, intakeReviewed, requestId, build }),
      });
      const result = await response.json();
      if (response.ok && typeof result.url === "string" && result.url.startsWith(`/coach/clients/${clientId}/`)) {
        const url = new URL(result.url, window.location.origin);
        url.searchParams.set("mode", "now");
        navigating = true;
        router.push(url.pathname + url.search);
        return;
      }
      if (result.requiresIntakeReview) setReview(true);
      if (result.needsBirthYear) setNeedsBirthYear(true);
      setError(result.error ?? "Workout couldn’t be generated. Try again.");
    } catch {
      setError("Connection interrupted. Your selections are still here.");
    } finally {
      if (!navigating) {
        inFlight.current = false;
        setPending(false);
      }
    }
  }

  return <section className={styles.workday} aria-labelledby="build-title">
    <header className={styles.workdayHeading}><div>
      <p className={styles.buildClient}>{name}</p>
      <h1 id="build-title">Build your workout</h1>
    </div></header>
    <form className={styles.buildForm} onSubmit={generate} aria-busy={pending}>
      <fieldset disabled={pending} className={styles.buildControls}>
        <legend className={styles.srOnly}>Workout setup</legend>
        <label>Workout type<select aria-label="Workout type" value={options.type} onChange={event => setType(event.target.value as WorkoutBuildOptions["type"])}>
          <option value="strength">Strength</option><option value="cardio">Cardio</option>
        </select></label>
        {options.type === "strength" && <label>Focus<select aria-label="Focus" value={options.focus ?? "full_body"} onChange={event => update({ ...options, focus: event.target.value as StrengthFocus })}>
          {Object.entries(STRENGTH_FOCUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>}
        <label>Duration<select aria-label="Duration" value={options.duration} onChange={event => update({ ...options, duration: Number(event.target.value) === 60 ? 60 : 45 })}>
          <option value={45}>45 min</option><option value={60}>60 min</option>
        </select></label>
      </fieldset>
      <fieldset disabled={pending} className={styles.buildSections}>
        <legend>Choose 3–5 sections</legend>
        <div className={styles.sectionGrid}>
          {(Object.entries(WORKOUT_SECTIONS) as [WorkoutSection, string][]).map(([section, label], index) => (
            <label key={section} className={styles.sectionChoice} data-section={section}>
              <input type="checkbox" checked={options.sections.includes(section)} onChange={() => toggle(section)} />
              <span className={styles.sectionPhoto} data-photo={index} aria-hidden="true" />
              <span className={styles.sectionLabel}>{label}</span>
              <span className={styles.sectionCheck} aria-hidden="true">{options.sections.includes(section) ? "✓" : ""}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className={styles.selectionCount}>
        {goal && <p className={styles.muted}>Initial selections suggested from the client’s intake</p>}
        <strong role="status">{options.sections.length} sections selected</strong>
      </div>
      {review && <label className={styles.reviewCheck}><input type="checkbox" name="intakeReviewed" value="yes" required />
        <span>I reviewed the client’s <Link href={intakeHref}>intake and restrictions</Link>.</span>
      </label>}
      {!hasIntake && <p role="status">Save the <Link href={intakeHref}>client’s intake</Link> before generating.</p>}
      {error && <p className={styles.buildError} role="alert">{error}</p>}
      <button type="submit" className={styles.primaryButton} disabled={pending || !hasIntake}>
        {pending ? "Generating workout…" : "Generate workout"} <span aria-hidden="true">→</span>
      </button>
    </form>
    {needsBirthYear && <WorkoutBirthYearForm clientId={clientId} />}
  </section>;
}
