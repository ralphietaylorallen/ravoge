"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { playerSessionAction, playerSetAction } from "@/app/client/workout-player-actions";
import { orderedPlayerSets, protocolTarget, workoutSections, workoutSectionLabel, type WorkoutProtocol } from "@/lib/workout-protocol";
import { loadInPounds, loadLabel, poundsInText } from "@/lib/weight-units";
import styles from "./workout-player.module.css";
import { startingLoadLabel, type LoadPrescription } from "@/lib/starting-load";
import { programBlockLabel } from "@/lib/client-training-program";
import { useDemo } from "./demo-context";
import { CancelActiveWorkout } from "./cancel-active-workout";
import { WorkoutAddSet } from "./workout-add-set";

type PlayerSet = { id: string; set_number: number; coach_added?: boolean; prescribed_reps?: number; prescribed_load?: number | null; prescribed_load_unit?: string | null; actual_reps: number | null; actual_load: number | null; actual_load_unit: string | null; actual_work_seconds: number | null; actual_distance: number | null; actual_rpe: number | null; client_result: string | null; completed_at: string | null; pain_reported: boolean; failure_notes: string | null; performed_library_exercise_id?: string | null };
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
  const priorLoad = role === "coach" && !demo && exercise.load_prescription?.calibrationRequired
    ? [...exercise.workout_sets].reverse().find(row => row.set_number < set.set_number
      && row.completed_at && !row.pain_reported && row.actual_load !== null && ["complete", "modified"].includes(row.client_result ?? ""))
    : undefined;
  const displayedLoad = loadInPounds(set.actual_load, set.actual_load_unit)
    ?? (priorLoad ? loadInPounds(priorLoad.actual_load, priorLoad.actual_load_unit) : prescribedLoad);
  const showLoad = role !== "coach" || !!demo || displayedLoad !== null || exercise.load_prescription?.calibrationRequired
    || exercise.exercise_library?.equipment_requirements.some(equipment => /dumbbells|barbell|kettlebells|sled|medicine_balls|cable_machine|selectorized_machine/.test(equipment));
  return <details id={`player-set-${set.id}`} className={styles.set} open={expanded}><summary>{label} · {set.client_result ?? (set.completed_at ? "recorded" : "not started")}{set.pain_reported ? " · pain reported" : ""}</summary>
    <form action={action} aria-label={`${exercise.exercise_name} ${label}`} onReset={event => event.preventDefault()}>
      <div className={styles.fields}>
        {(!p || p.measurement === "reps") && <label>Actual repetitions<input name="reps" type="number" min={0} max={1000} defaultValue={set.actual_reps ?? (set.coach_added ? set.prescribed_reps : exercise.reps)} disabled={locked}/></label>}
        {p?.measurement === "time" && <label>Actual work seconds<input name="seconds" type="number" min={0} max={7200} defaultValue={set.actual_work_seconds ?? p.workSeconds ?? ""} disabled={locked}/></label>}
        {p?.measurement === "distance" && <label>Actual distance ({p.distanceUnit})<input name="distance" type="number" step="0.5" min={0} max={10000} defaultValue={set.actual_distance ?? p.distance ?? ""} disabled={locked}/></label>}
        {showLoad && <label>Load (lb{exercise.load_prescription?.semantics === "each_hand" ? " per hand" : ""})<input name="load" type="number" inputMode="decimal" step="any" min={0} max={100000} defaultValue={displayedLoad ?? ""} disabled={locked}/></label>}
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

function CoachLoggedSet({ exercise, set, workoutId, substitutions, onSave, onSync }: {
  exercise: PlayerExercise; set: PlayerSet; workoutId: string; substitutions: { id: string; name: string }[];
  onSave: () => void; onSync: (setId: string, saving: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const saving = useRef(false);
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const router = useRouter();
  const protocol = exercise.prescription_details;
  const measurement = protocol?.measurement ?? "reps";
  const field = measurement === "time" ? "seconds" : measurement === "distance" ? "distance" : "reps";
  const unit = field === "seconds" ? "sec" : field === "distance" ? protocol?.distanceUnit ?? "meters" : "reps";
  const target = field === "seconds" ? protocol?.workSeconds : field === "distance" ? protocol?.distance : set.prescribed_reps ?? exercise.reps;
  const actual = field === "seconds" ? set.actual_work_seconds : field === "distance" ? set.actual_distance : set.actual_reps;
  const targetLoad = loadInPounds(set.prescribed_load ?? exercise.load, set.prescribed_load == null ? exercise.load_unit : set.prescribed_load_unit);
  const actualLoad = loadInPounds(set.actual_load, set.actual_load_unit);
  const weighted = actualLoad !== null || targetLoad !== null || exercise.load_prescription?.calibrationRequired === true ||
    exercise.exercise_library?.equipment_requirements.some(item => /dumbbells|barbell|kettlebells|sled|medicine_balls|cable_machine|selectorized_machine/.test(item));
  const label = `${set.coach_added ? "Extra set" : "Set"} ${set.set_number}`;
  const result = set.client_result;
  const summary = result === "missed" ? "Skipped" : !set.completed_at ? `${target ?? "—"} ${unit} planned`
    : actual === null ? "Result unavailable" : actual === target ? `${actual} ${unit}` : `${actual} of ${target ?? "—"} ${unit}`;
  const loadSummary = weighted && set.completed_at && result !== "missed"
    ? actualLoad === null ? "Load unrecorded" : `${actualLoad} lb${exercise.load_prescription?.semantics === "each_hand" ? " per hand" : ""}` : "";

  async function save(form: FormData, result: "complete" | "modified" | "missed") {
    if (saving.current) return;
    saving.current = true;
    onSave();
    onSync(set.id, true);
    setPending(true);
    setMessage("");
    form.set("result", result);
    form.set("expectedRecordedAt", set.completed_at ?? "");
    const signature = JSON.stringify([...form]);
    if (!retry.current || retry.current.signature !== signature) retry.current = { signature, id: crypto.randomUUID() };
    form.set("coachEditRequest", retry.current.id);
    try {
      const response = await playerSetAction("coach", workoutId, set.id, { status: "idle" }, form);
      if (response.status === "success") {
        setEditing(false);
        setMessage("Set recorded.");
        router.refresh();
      } else {
        setMessage(response.message ?? "Set couldn’t be saved.");
      }
    } catch {
      setMessage("Connection interrupted. Try the same action again.");
    } finally {
      saving.current = false;
      onSync(set.id, false);
      setPending(false);
    }
  }

  function complete() {
    const form = new FormData();
    if (target !== undefined && target !== null) form.set(field, String(target));
    const load = set.completed_at ? actualLoad : targetLoad;
    if (load !== null) form.set("load", String(load));
    void save(form,"complete");
  }

  return <li className={styles.coachSet}>
    <div className={styles.coachSetLine}>
      <strong>{label}</strong>
      <span>{summary}{loadSummary && <small>{loadSummary}</small>}</span>
      <div className={styles.actions}>
        {!set.completed_at && <button type="button" className={styles.primary} disabled={pending} onClick={complete}>Complete</button>}
        {result === "complete" && <span className={styles.setComplete}>✓ Complete</span>}
        {result === "modified" && <span className={styles.setModified}>Modified</span>}
        <button type="button" disabled={pending} aria-expanded={editing} aria-label={`Edit ${label}`} onClick={() => setEditing(!editing)}>Edit</button>
      </div>
    </div>
    {editing && <form aria-label={`Record actuals for ${label}`} onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const submitter = (event.nativeEvent as SubmitEvent).submitter;
      const skipped = submitter instanceof HTMLButtonElement && submitter.value === "missed";
      const load = form.get("load") === "" ? null : form.has("load") ? Number(form.get("load")) : null;
      const changed = Number(form.get(field)) !== target || (targetLoad !== null && load !== targetLoad)
        || !!form.get("substitutionId") || form.get("pain") === "yes";
      void save(form, skipped ? "missed" : changed ? "modified" : "complete");
    }}>
      <div className={styles.fields}>
        <label>Actual {unit}<input name={field} type="number" min={0} max={field === "reps" ? 1000 : field === "seconds" ? 7200 : 10000}
          required step={field === "distance" ? "any" : 1} defaultValue={actual ?? target ?? ""} disabled={pending}/></label>
        {weighted && <label>Actual load (lb{exercise.load_prescription?.semantics === "each_hand" ? " per hand" : ""})
          <input name="load" type="number" min={0} max={100000} step="any" defaultValue={(set.completed_at ? actualLoad : targetLoad) ?? ""} disabled={pending}/></label>}
        {!!substitutions.length && <label>Coach-approved substitution<select name="substitutionId" defaultValue={set.performed_library_exercise_id ?? ""} disabled={pending}>
          <option value="">Original exercise</option>{substitutions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
      </div>
      <label className={styles.pain}><input name="pain" type="checkbox" value="yes" defaultChecked={set.pain_reported} disabled={pending}/>Pain or problem</label>
      <label>Notes<textarea name="notes" maxLength={1000} defaultValue={set.failure_notes ?? ""} disabled={pending}/></label>
      <div className={styles.actions}>
        <button type="submit" className={styles.primary} disabled={pending}>Record change</button>
        <button type="submit" formNoValidate value="missed" disabled={pending}>Skip set</button>
      </div>
    </form>}
    {(pending || message) && <p className={styles.setSync} role="status">{pending ? "Saving…" : message}</p>}
  </li>;
}

export function ClientWorkoutPlayer({ workoutId, title, goal, duration, status, exercises, substitutions = [], role = "client", clientName }: { clientName?: string; workoutId: string; title: string; goal: string | null; duration: number | null; status: string; exercises: PlayerExercise[]; substitutions?: { id: string; name: string }[]; role?: "client" | "coach" | "owner" }) {
  const demo=useDemo();
  const [state, action, pending] = useActionState(demo?.session ?? playerSessionAction.bind(null, role, workoutId), { status: "idle" as const });
  const router = useRouter();
  useEffect(() => { if (state.status === "success"&&!demo) router.refresh(); }, [state, router, demo]);
  const plannedSets = exercises.flatMap(e => e.workout_sets.filter(s => !s.coach_added));
  const recorded = plannedSets.filter(s => s.completed_at).length;
  const locked = ["completed", "cancelled"].includes(status);
  const coach = role === "coach" && !demo;
  const preview = coach && status === "assigned";
  const [overview, setOverview] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const [savingSets, setSavingSets] = useState<string[]>([]);
  const exercisePanel = useRef<HTMLHeadingElement>(null);
  const recordedIds = new Set(exercises.flatMap(e => e.workout_sets.filter(s => s.completed_at).map(s => s.id)));
  const next = orderedPlayerSets(exercises).find(({ set }) => !recordedIds.has(set.id));
  const focused = coach && !locked;
  const selectedId = selection ?? next?.exercise.id;
  const selectedIndex = exercises.findIndex(exercise => exercise.id === selectedId);
  const activeIndex = selectedIndex >= 0 ? selectedIndex
    : status === "in_progress" && recorded > 0 ? Math.max(0, exercises.length - 1) : 0;
  const current = exercises[activeIndex];
  const visible = focused && current ? [current] : exercises;
  function showExercise(index: number) {
    const exercise = exercises[index];
    if (!exercise) return;
    setSelection(exercise.id);
    setOverview(false);
    requestAnimationFrame(() => exercisePanel.current?.focus({ preventScroll: true }));
  }

  return <section className={`${styles.player} ${focused ? styles.focused : ""}`} data-workout-status={status} aria-label="Ravoge workout player"><header className={styles.header}>
    {focused ? <><h2>{clientName ? `${clientName}’s workout` : title}</h2>{preview && <p>{title}{duration ? ` · ${duration} min` : ""}</p>}</>
      : <><span>RAVOGE · TRAIN WITH INTENT</span><p className={styles.title}>{title}</p><p>{goal ?? "Coach-approved training"} · {duration ? `About ${duration} minutes` : "Follow your Coach’s timing"}</p></>}
    {!preview && (focused ? <p aria-live="polite">{recorded} / {plannedSets.length} sets recorded</p>
      : <><label>Workout progress<progress max={Math.max(1, plannedSets.length)} value={recorded}/></label><p>{recorded} / {plannedSets.length} planned sets recorded</p></>)}
    {(status === "assigned") && <form action={action}><button className={styles.primary} name="intent" value="start" disabled={locked || pending}>{pending ? "Starting…" : "Start workout"}</button></form>}
    {preview && state.message && <p role="status">{state.message}</p>}
    {!focused && status === "in_progress" && <a className={styles.next} href="#save-training">Finish workout</a>}
    {!focused && !preview && !locked && next && <a className={styles.next} href={`#player-set-${next.set.id}`}>Next: {next.exercise.exercise_name} · {next.set.coach_added ? "Extra set" : ["superset", "circuit", "stations", "emom", "rounds"].includes(next.exercise.prescription_details?.format ?? "") ? "Round / visit" : "Set"} {next.set.set_number}</a>}
  </header>
    {focused && current && <nav className={`${styles.workoutNavigation} ${styles.coachNavigation}`} aria-label="Workout exercises">
      <button type="button" disabled={activeIndex === 0} onClick={() => showExercise(activeIndex - 1)}>Previous</button>
      <button type="button" aria-expanded={overview} aria-controls="workout-overview" onClick={() => setOverview(!overview)}>
        {overview ? "Hide overview" : "Overview"}
      </button>
    </nav>}
    {focused && overview && <section id="workout-overview" className={styles.block} aria-label="Workout overview">
      <h3>Workout overview</h3>
      {workoutSections(exercises, row => row.prescription_details).map(([label, rows]) => <details className={styles.overviewBlock} key={label}>
        <summary>{label} · {rows.length} {rows.length === 1 ? "exercise" : "exercises"}</summary>
        <ol className={styles.overviewList}>{rows.map(exercise => {
          const index = exercises.indexOf(exercise);
          return <li key={exercise.id}><button type="button" aria-current={activeIndex === index ? "step" : undefined} onClick={() => showExercise(index)}>
            <span><strong>{exercise.exercise_name}</strong><small>{protocolTarget(exercise.sets, exercise.reps, exercise.prescription_details, false)}</small></span>
            <span>{exercise.workout_sets.length > 0 && exercise.workout_sets.every(set => set.completed_at) ? "Done" : activeIndex === index ? "Current" : index + 1}</span>
          </button></li>;
        })}</ol>
      </details>)}
    </section>}
    <div className={styles.exercisePane} hidden={focused && overview}>
    {!focused && <h3>Exercises</h3>}
    {visible.map((exercise, visibleIndex) => {
      const index = focused ? activeIndex : visibleIndex;
      const p = exercise.prescription_details;
      const nextProtocol = exercises[index + 1]?.prescription_details;
      const superset = p?.format === "superset";
      const supersetContinues = superset && nextProtocol?.format === p.format && nextProtocol.block === p.block && nextProtocol.group === p.group;
      const options = substitutions.filter(s => p?.substitutionIds.includes(s.id));
      return <article id={`player-exercise-${index}`} key={exercise.id} className={styles.block}>
        <div className={styles.blockHeading}><span>{focused ? `Exercise ${index + 1} of ${exercises.length}` : String(index + 1).padStart(2, "0")} · {(coach ? workoutSectionLabel(p) : programBlockLabel(p)) ?? "Training"}</span>{p?.format && p.format !== "straight" && <span>{p.format}{p.group ? ` · ${p.group}` : ""}</span>}</div>
        <h3 ref={focused ? exercisePanel : undefined} tabIndex={focused ? -1 : undefined}>{exercise.exercise_name}</h3>
        <p className={styles.target}>{protocolTarget(exercise.sets, exercise.reps, p, role === "client")}{exercise.load !== null
          ? ` · ${exercise.load_prescription ? startingLoadLabel(exercise.load, exercise.load_prescription) : loadLabel(exercise.load, exercise.load_unit)}` : ""}</p>
        {exercise.load_prescription?.calibrationRequired && exercise.load === null && <p>Choose a load on the first set.</p>}
        {exercise.load_prescription?.bandResistance && <p>Band: {exercise.load_prescription.bandResistance}</p>}
        {exercise.load_prescription?.coachReviewRequired && <p role="status">Review the client’s last session before increasing the load.</p>}
        {p?.format === "emom" && <p>Begin this station every {p.intervalSeconds}s slot. Rest for the remainder; keep the shared group order.</p>}
        {p?.format === "amrap" && <p>{p.blockDurationSeconds}s for this entire group. Repeat its movements at controlled effort; no fixed number of rounds is prescribed.</p>}
        {["circuit", "superset", "stations", "rounds"].includes(p?.format ?? "") && <p>Complete the group in the Coach’s listed order, then repeat for the prescribed rounds.</p>}
        {(exercise.exercise_library?.coach_cue || exercise.notes) && <details className={styles.coachCues}><summary>Exercise cues</summary>
          {exercise.exercise_library?.coach_cue && <p>{exercise.exercise_library.coach_cue}</p>}
          {exercise.notes && <p>{poundsInText(exercise.notes)}</p>}
        </details>}{supersetContinues ? <p>Continue straight to {exercises[index + 1].exercise_name}.</p>
          : <p>{superset ? "Rest after round" : "Rest"}: {exercise.rest_seconds ?? 0}s as prescribed.</p>}
        {!preview && <><WorkoutTimer work={p?.format === "amrap" ? p.blockDurationSeconds ?? 0 : p?.format === "emom" ? p.workSeconds ?? p.intervalSeconds ?? 0 : p?.workSeconds ?? 0} rest={p?.format === "emom" ? p.workSeconds ? Math.max(0, (p.intervalSeconds ?? 0) - p.workSeconds) : 0 : exercise.rest_seconds ?? 0} workLabel={p?.format === "emom" && p.measurement !== "time" ? "Slot" : "Work"}/>
        {coach ? <ul className={styles.coachSets}>{[...exercise.workout_sets].sort((a, b) => a.set_number - b.set_number)
          .map(set => <CoachLoggedSet key={set.id} set={set} exercise={exercise} workoutId={workoutId} substitutions={options}
            onSave={() => setSelection(exercise.id)}
            onSync={(id, saving) => setSavingSets(current => saving ? [...current, id] : current.filter(previous => previous !== id))} />)}
        </ul> : [...exercise.workout_sets].sort((a, b) => a.set_number - b.set_number).map(set => <PlayerSetForm key={set.id} set={set} exercise={exercise} workoutId={workoutId} locked={locked} expanded={!locked && (next?.exercise.id === exercise.id ? next.set.id === set.id
          : focused && exercise.workout_sets.find(candidate => !candidate.completed_at)?.id === set.id)} role={role} substitutions={options}/>)}</>}
        {coach && status === "in_progress" && <WorkoutAddSet workoutId={workoutId} exerciseId={exercise.id} exerciseName={exercise.exercise_name} sets={exercise.workout_sets} />}
        {!focused && index + 1 < exercises.length && (!superset || supersetContinues) && <a className={styles.next} href={`#player-exercise-${index + 1}`}>Next exercise →</a>}
      </article>;
    })}
    </div>
    {focused && status === "in_progress" && !overview && activeIndex + 1 < exercises.length &&
      <button className={`${styles.primary} ${styles.nextCoachExercise}`} type="button" disabled={savingSets.length > 0}
        onClick={() => showExercise(activeIndex + 1)}>Next exercise <span aria-hidden="true">→</span></button>}
    {focused && status === "in_progress" && <details className={styles.sessionActions}><summary>Session actions</summary>
      <Link href="/coach">Back to Today</Link><CancelActiveWorkout workoutId={workoutId} returnToToday />
    </details>}
    {!focused && !preview && !locked && recorded !== plannedSets.length && <p>{demo ? "TEST: You can finish now without recording every set." :
      "You can save now. Unrecorded sets do not count toward your score."}</p>}
    {!preview && !locked && <form id="save-training" action={action} noValidate={!!demo} className={styles.block}><h3>{coach ? "Complete workout" : "Save workout"}</h3>
      {coach && recorded < plannedSets.length && <p>Unrecorded sets won’t count toward the score.</p>}
      {coach ? <details><summary>Add session details</summary><div className={styles.fields}>
        <label>Session duration (minutes)<input name="duration" type="number" min={1} max={480}/></label>
        <label>Client feedback<textarea name="feedback" maxLength={2000} rows={3}/></label>
        <label>Coach notes<textarea name="coachNotes" maxLength={4000} rows={3}/></label>
      </div></details> : <details><summary>Add feedback</summary>
        <label>How difficult was today’s workout?<select name="difficulty" defaultValue=""><option value="">Optional</option>{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n} — {n === 1 ? "Easy" : n === 5 ? "Very difficult" : "Moderate"}</option>)}</select></label>
        <label>Short feedback (optional)<textarea name="feedback" maxLength={2000} rows={3}/></label>
      </details>}
      <button className={styles.primary} name="intent" value="finish" disabled={pending || savingSets.length > 0}>{pending ? "Saving…" : coach ? "Complete workout" : "Save Workout & Score"}</button>
      {state.message && <p role="status">{state.message}</p>}
    </form>}
  </section>;
}
