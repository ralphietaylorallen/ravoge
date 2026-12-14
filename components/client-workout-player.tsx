"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { playerSessionAction, playerSetAction } from "@/app/client/workout-player-actions";
import { orderedPlayerSets, protocolTarget, type WorkoutProtocol } from "@/lib/workout-protocol";
import { programBlockLabel } from "@/lib/client-training-program";
import { loadInPounds, loadLabel, poundsInText } from "@/lib/weight-units";
import styles from "./workout-player.module.css";
import { startingLoadLabel, type LoadPrescription } from "@/lib/starting-load";
import { useDemo } from "./demo-context";
import { WorkoutAddSet } from "./workout-add-set";
import { WorkoutEquipmentSummary } from "./workout-equipment-summary";

type PlayerSet = { id: string; set_number: number; coach_added?: boolean; prescribed_reps?: number; prescribed_load?: number | null; prescribed_load_unit?: string | null; actual_reps: number | null; actual_load: number | null; actual_load_unit: string | null; actual_work_seconds: number | null; actual_distance: number | null; actual_rpe: number | null; client_result: string | null; completed_at: string | null; pain_reported: boolean; failure_notes: string | null };
export type PlayerExercise = { id: string; exercise_name: string; sets: number; reps: number; load: number | null; load_unit?: string | null; load_prescription?: LoadPrescription | null; rest_seconds: number | null; notes: string | null; prescription_details: WorkoutProtocol | null; workout_sets: PlayerSet[]; exercise_library: { coach_cue: string | null; equipment_requirements: string[] } | null };

export function WorkoutTimer({ work, rest, workLabel = "Work" }: { work: number; rest: number; workLabel?: string }) {
  const [timer, setTimer] = useState({ remaining: 0, phase: "Rest", running: false, end: 0 });
  const { remaining, phase, running } = timer;
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setTimer(v => {
      const left = Math.ceil((v.end - Date.now()) / 1000);
      if (left > 0) return { ...v, remaining: left };
      if (v.phase === "Work" && rest > 0 && v.end + rest * 1000 > Date.now()) return { remaining: Math.ceil((v.end + rest * 1000 - Date.now()) / 1000), phase: "Rest", running: true, end: v.end + rest * 1000 };
      return { ...v, remaining: 0, running: false };
    }), 250);
    return () => window.clearInterval(id);
  }, [running, rest]);
  function start(seconds: number, label: string) { setTimer({ remaining: seconds, phase: label, running: true, end: Date.now() + seconds * 1000 }); }
  return <div className={styles.timer}><span role="timer" aria-label={`${phase} timer`}>{phase} · {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}</span>
    <div className={styles.actions}>{work > 0 && <button type="button" onClick={() => start(work, workLabel)}>Start interval timer</button>}{rest > 0 && <button type="button" onClick={() => start(rest, "Rest")}>Start rest timer ({rest}s)</button>}
      <button type="button" disabled={!remaining} onClick={() => setTimer(v => ({ ...v, remaining: v.running ? Math.max(0, Math.ceil((v.end - Date.now()) / 1000)) : v.remaining, running: !v.running, end: v.running ? v.end : Date.now() + v.remaining * 1000 }))}>{running ? "Pause timer" : "Resume timer"}</button><button type="button" onClick={() => setTimer(v => ({ ...v, remaining: 0, running: false }))}>Reset timer</button></div>
  </div>;
}

function PlayerSetForm({ set, exercise, workoutId, locked, expanded, role, substitutions }: { set: PlayerSet; exercise: PlayerExercise; workoutId: string; locked: boolean; expanded: boolean; role: "client" | "coach" | "owner"; substitutions: { id: string; name: string }[] }) {
  const demo=useDemo();
  const [state, action, pending] = useActionState(demo ? demo.recordSet.bind(null,set.id) : playerSetAction.bind(null, role, workoutId, set.id), { status: "idle" as const });
  const router = useRouter();
  useEffect(() => { if (state.status === "success"&&!demo) router.refresh(); }, [state, router, demo]);
  const p = exercise.prescription_details;
  const label = `${set.coach_added ? "Extra set" : "Set"} ${set.set_number}`;
  const prescribedLoad = set.coach_added ? loadInPounds(set.prescribed_load, set.prescribed_load_unit) : loadInPounds(exercise.load, exercise.load_unit);
  return <details id={`player-set-${set.id}`} className={styles.set} open={expanded}><summary>{label} · {set.client_result ?? (set.completed_at ? "recorded" : "not started")}{set.pain_reported ? " · pain reported" : ""}</summary>
    <form action={action} aria-label={`${exercise.exercise_name} ${label}`} onReset={event => event.preventDefault()}>
      <div className={styles.fields}>
        {(!p || p.measurement === "reps") && <label>Actual repetitions<input name="reps" type="number" min={0} max={1000} defaultValue={set.actual_reps ?? (set.coach_added ? set.prescribed_reps : exercise.reps)} disabled={locked}/></label>}
        {p?.measurement === "time" && <label>Actual work seconds<input name="seconds" type="number" min={0} max={7200} defaultValue={set.actual_work_seconds ?? p.workSeconds ?? ""} disabled={locked}/></label>}
        {p?.measurement === "distance" && <label>Actual distance ({p.distanceUnit})<input name="distance" type="number" step="0.5" min={0} max={10000} defaultValue={set.actual_distance ?? p.distance ?? ""} disabled={locked}/></label>}
        <label>Actual load (lb, optional)<input name="load" type="number" step="any" min={0} max={100000} defaultValue={loadInPounds(set.actual_load, set.actual_load_unit) ?? prescribedLoad ?? ""} disabled={locked}/></label>
        <input name="loadUnit" type="hidden" value="lb" />
        {role === "client" && <label>Actual effort (RPE, optional)<input name="rpe" type="number" min={1} max={10} step="0.5" defaultValue={set.actual_rpe ?? ""} disabled={locked}/></label>}
        {substitutions.length > 0 && <label>Coach-approved substitution<select name="substitutionId" disabled={locked}><option value="">Original exercise</option>{substitutions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
      </div>
      <label className={styles.pain}><input type="checkbox" name="pain" value="yes" defaultChecked={set.pain_reported} disabled={locked}/>Pain or problem — stop if needed and tell your Coach</label>
      <label>Modification / pain location / notes<textarea name="notes" defaultValue={set.failure_notes ?? ""} maxLength={1000} rows={2} disabled={locked}/></label>
      <div className={styles.actions}><button className={styles.primary} name="result" value="complete" disabled={pending || locked}>Complete set</button><button name="result" value="modified" disabled={pending || locked}>Modified</button><button name="result" value="missed" disabled={pending || locked} formNoValidate>{role === "coach" ? "Skip set" : "Missed"}</button></div>
      {state.message && <p role="status">{state.message}</p>}
    </form>
  </details>;
}

export function ClientWorkoutPlayer({ workoutId, title, goal, duration, status, exercises, substitutions = [], role = "client" }: { workoutId: string; title: string; goal: string | null; duration: number | null; status: string; exercises: PlayerExercise[]; substitutions?: { id: string; name: string }[]; role?: "client" | "coach" | "owner" }) {
  const demo=useDemo();
  const [state, action, pending] = useActionState(demo?.session ?? playerSessionAction.bind(null, role, workoutId), { status: "idle" as const });
  const router = useRouter();
  useEffect(() => { if (state.status === "success"&&!demo) router.refresh(); }, [state, router, demo]);
  const plannedSets = exercises.flatMap(e => e.workout_sets.filter(s => !s.coach_added));
  const recorded = plannedSets.filter(s => s.completed_at).length;
  const locked = ["completed", "cancelled"].includes(status);
  const coach = role === "coach" && !demo;
  const preview = coach && status === "assigned";
  const recordedIds = new Set(exercises.flatMap(e => e.workout_sets.filter(s => s.completed_at).map(s => s.id)));
  const next = orderedPlayerSets(exercises).find(({ set }) => !recordedIds.has(set.id));
  return <section className={styles.player} data-workout-status={status} aria-label="Ravoge workout player"><header className={styles.header}>
    <p className={styles.title}>{title}</p>
    {(duration || goal) && <p>{[duration && `${duration} min`, goal].filter(Boolean).join(" · ")}</p>}
    {!preview && <div className={styles.progress}>
      <span role="status">{recorded} of {plannedSets.length} planned sets recorded</span>
      <progress aria-label="Workout progress" max={Math.max(1, plannedSets.length)} value={recorded}/>
    </div>}
    {preview && <WorkoutEquipmentSummary requirements={exercises.map(exercise => exercise.exercise_library?.equipment_requirements)} />}
    {(!coach || preview) && <form action={action}><button className={styles.primary} name="intent" value="start" disabled={locked || pending}>{preview && pending ? "Starting workout…" : status === "assigned" ? "Start workout" : locked ? "Workout closed" : "Continue workout"}</button></form>}
    {preview && state.message && <p role="status">{state.message}</p>}
    {!preview && !locked && <div className={styles.sessionShortcuts}>
      {next && <a className={styles.next} href={`#player-set-${next.set.id}`}>Next: {next.exercise.exercise_name} · {next.set.coach_added ? "Extra set" : ["superset", "circuit", "stations", "emom", "rounds"].includes(next.exercise.prescription_details?.format ?? "") ? "Round / visit" : "Set"} {next.set.set_number}</a>}
      {status === "in_progress" && <a className={styles.next} href="#finish-workout">Go to finish</a>}
    </div>}
  </header><h3>Exercises</h3>
    {exercises.map((exercise, index) => {
      const p = exercise.prescription_details;
      const previousProtocol = exercises[index - 1]?.prescription_details;
      const nextProtocol = exercises[index + 1]?.prescription_details;
      const superset = p?.format === "superset";
      const supersetContinues = superset && nextProtocol?.format === p.format && nextProtocol.block === p.block && nextProtocol.group === p.group;
      const options = substitutions.filter(s => p?.substitutionIds.includes(s.id));
      const work = p?.format === "amrap" ? p.blockDurationSeconds ?? 0 : p?.format === "emom" ? p.workSeconds ?? p.intervalSeconds ?? 0 : p?.workSeconds ?? 0;
      const rest = p?.format === "emom" ? p.workSeconds ? Math.max(0, (p.intervalSeconds ?? 0) - p.workSeconds) : 0 : exercise.rest_seconds ?? 0;
      const band = exercise.load_prescription?.bandResistance;
      const cue = exercise.exercise_library?.coach_cue;
      const equipment = exercise.exercise_library?.equipment_requirements ?? [];
      const firstInGroup = p && (previousProtocol?.format !== p.format || previousProtocol?.block !== p.block || previousProtocol?.group !== p.group);
      const load = loadInPounds(exercise.load, exercise.load_unit);
      return <article id={`player-exercise-${index}`} key={exercise.id} className={styles.block} data-current={next?.exercise.id === exercise.id ? "true" : undefined}>
        {p && <div className={styles.blockHeading}><span>{p.block === "cooldown" ? "Cooldown" : programBlockLabel(p)}</span>{p.format !== "straight" && <span>{p.format}{p.group ? ` · ${p.group}` : ""}</span>}</div>}
        <h4>{exercise.exercise_name}</h4><p className={styles.target}>{protocolTarget(exercise.sets, exercise.reps, p, role === "client")}{load !== null
          ? ` · ${exercise.load_prescription ? startingLoadLabel(load, exercise.load_prescription) : loadLabel(load, "lb")}` : ""}{band ? ` · Band: ${band}` : ""}</p>
        {p?.format === "emom" && <p>Start this station every {p.intervalSeconds}s.</p>}
        {firstInGroup && p?.format === "amrap" && <p>Repeat the group at a controlled pace for {p.blockDurationSeconds}s.</p>}
        {firstInGroup && p && ["circuit", "superset", "stations", "rounds"].includes(p.format) && <p>Complete the group in order, then repeat for the prescribed rounds.</p>}
        {load === null && exercise.load_prescription?.calibrationRequired && <p>Confirm starting load with the coach.</p>}
        {exercise.notes && <p>{poundsInText(exercise.notes)}</p>}
        {supersetContinues ? <p>Continue straight to {exercises[index + 1].exercise_name}.</p>
          : rest > 0 && <p>{superset ? "Rest after round" : "Rest"} · {rest}s</p>}
        {(cue || equipment.length > 0) && <details className={styles.exerciseDetails}><summary>Exercise details</summary>
          {cue && <p>{cue}</p>}
          {equipment.length > 0 && <p>Equipment · {equipment.join(", ").replaceAll("_", " ")}</p>}
        </details>}
        {!preview && <>{!locked && (work > 0 || rest > 0) && <WorkoutTimer work={work} rest={rest} workLabel={p?.format === "emom" && p.measurement !== "time" ? "Slot" : "Work"}/>}
        {[...exercise.workout_sets].sort((a, b) => a.set_number - b.set_number).map(set => <PlayerSetForm key={set.id} set={set} exercise={exercise} workoutId={workoutId} locked={locked} expanded={!locked && next?.set.id === set.id} role={role} substitutions={options}/>)}</>}
        {coach && status === "in_progress" && <WorkoutAddSet workoutId={workoutId} exerciseId={exercise.id} exerciseName={exercise.exercise_name} sets={exercise.workout_sets} />}
      </article>;
    })}
    {!preview && !locked && recorded !== plannedSets.length && <p>{demo ? "TEST: You can finish now without recording every set." :
      coach ? "You can save now. Sets you leave blank stay unrecorded." :
      `Record the remaining ${plannedSets.length-recorded} planned sets before completing this workout. You can mark a set Modified or Missed when needed.`}</p>}
    {!preview && !locked && <form id="finish-workout" action={action} noValidate={!!demo} className={styles.block}><h3>{coach ? "Finish workout" : "Finish and reflect"}</h3>
      {coach ? <details><summary>Add session details</summary><div className={styles.fields}>
        <label>Session duration (minutes)<input name="duration" type="number" min={1} max={480}/></label>
        <label>Client feedback<textarea name="feedback" maxLength={2000} rows={3}/></label>
        <label>Coach notes<textarea name="coachNotes" maxLength={4000} rows={3}/></label>
      </div></details> : <>
        <label>How difficult was today’s workout?<select name="difficulty" required defaultValue=""><option value="" disabled>Choose 1–5</option>{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} — {n === 1 ? "Easy" : n === 5 ? "Very difficult" : "Moderate"}</option>)}</select></label>
        <label>Short feedback (optional)<textarea name="feedback" maxLength={2000} rows={3}/></label>
      </>}
      <button className={styles.primary} name="intent" value="finish" disabled={pending || (!demo && !coach && (recorded !== plannedSets.length || plannedSets.length === 0))}>{pending ? "Saving…" : coach ? "Save Workout & Score" : "Complete workout"}</button>
      {state.message && <p role="status">{state.message}</p>}
    </form>}
  </section>;
}
