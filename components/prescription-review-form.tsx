"use client";

import { programBlockLabel } from "@/lib/client-training-program";
import { Fragment } from "react";
import { startTransition, useActionState, useState } from "react";

import { approvePrescriptionAction, type PrescriptionActionState } from "@/app/coach/actions";

import { loadInPounds, poundsInText } from "@/lib/weight-units";
import styles from "./dashboard.module.css";
import workspace from "./coach-workspace.module.css";
import { previewWorkoutSwap } from "@/app/coach/workout-actions";
import { defaultProtocol, estimateWorkoutSeconds, protocolTarget, workoutSections, type WorkoutProtocol } from "@/lib/workout-protocol";
import { WorkoutProtocolFields } from "./workout-protocol-fields";
import { roundedPercentageLoad, type WeightCapability } from "@/lib/equipment-weights";
import { startingLoadLabel, type LoadPrescription } from "@/lib/starting-load";
import { useDemo } from "./demo-context";

export type RecommendationExercise = {
  libraryExerciseId: string;
  load: number | string | null;
  loadUnit?: string | null;
  name: string;
  notes: string | null;
  reason: string;
  reps: number;
  restSeconds: number | null;
  sets: number;
  targetRpe?: number;
  protocol?: WorkoutProtocol;
  loadPrescription?: LoadPrescription & { coachingRule?: string };
  referenceLoadLb?: string | null;
  bandResistance?: string | null;
  programmingSources?: { title: string; reviewId: string; revision: number }[];
};

type ExerciseOption = {
  default_rep_min: number;
  default_set_min: number;
  id: string;
  name: string;
  equipment_requirements?: string[];
  weight_semantics?: string;
  prescription_type?: string;
};

type ReviewRow = RecommendationExercise & { rowId: number };
const weightedEquipment = ["barbell", "dumbbells", "kettlebells", "sled", "medicine_balls", "cable_machine", "selectorized_machine"];
function changedExerciseLoad(option?: ExerciseOption): LoadPrescription {
  const kind = option?.prescription_type;
  const calibrationRequired = kind ? ["weighted", "carry", "sled"].includes(kind)
    : option?.equipment_requirements?.some(equipment => weightedEquipment.includes(equipment)) === true;
  return { semantics: option?.weight_semantics, basis: "Coach override", calibrationRequired,
    explanation: calibrationRequired ? "Confirm a starting weight for the replacement exercise." : kind === "bodyweight" ? "Bodyweight" : "Use the prescribed target." };
}

function bandTarget(row: RecommendationExercise, option?: ExerciseOption) {
  if (!option?.equipment_requirements?.includes("bands")) return "";
  return row.bandResistance || row.loadPrescription?.bandResistance ||
    (/assist/i.test(row.name) ? "Use enough band assistance for controlled reps" : "Start with a light band");
}

export function PrescriptionReviewForm({
  clientId,
  exercises,
  exerciseOptions,
  prescriptionId,
  scheduledDate,
  title,
  duration,
  scheduledDuration,
  quality = false,
  weightCapabilities = [],
  instructions = "",
  draftRevision = 0,
  bookingId,
  automaticTitle = false,
  scheduledTime,
  lockedSchedule = false,
  showProgramBlocks = false,
  workoutNow = false,
  catalogSwaps,
}: {
  clientId: string;
  exercises: RecommendationExercise[];
  exerciseOptions: ExerciseOption[];
  prescriptionId: string;
  scheduledDate: string;
  title: string;
  duration: number;
  scheduledDuration?: number;
  quality?: boolean;
  weightCapabilities?: WeightCapability[];
  instructions?: string;
  draftRevision?: number;
  bookingId?: string;
  automaticTitle?: boolean;
  scheduledTime?: string;
  lockedSchedule?: boolean;
  showProgramBlocks?: boolean;
  workoutNow?: boolean;
  catalogSwaps?: Record<string, { id: string; name: string }[]>;
}) {
  const demo=useDemo();
  const approve = demo?.approve ?? approvePrescriptionAction.bind(null, clientId, prescriptionId);
  const [revision,setRevision]=useState(draftRevision);
  async function submitReview(previous:PrescriptionActionState,form:FormData):Promise<PrescriptionActionState> {
    form.set("draftRevision",String(revision));
    const next:PrescriptionActionState=await approve(previous,form);
    if(next.draftRevision!==undefined)setRevision(next.draftRevision);
    return next;
  }
  const [state, action, pending] = useActionState<PrescriptionActionState, FormData>(submitReview, { status: "idle" });
  const [intent,setIntent]=useState("assign");
  const [rows, setRows] = useState<ReviewRow[]>(exercises.map((exercise, index) => ({ ...exercise, rowId: index + 1 })));
  const requiredEquipment = [...new Set(rows.flatMap(row =>
    exerciseOptions.find(option => option.id === row.libraryExerciseId)?.equipment_requirements ?? []))].sort();
  const equipmentKnown = rows.every(row => exerciseOptions.some(option => option.id === row.libraryExerciseId));
  const estimatedMinutes = scheduledDuration ? Math.ceil(estimateWorkoutSeconds(rows) / 60) : null;
  const [nextId, setNextId] = useState(exercises.length + 1);
  const firstOption = exerciseOptions[0];
  const [loadMessage, setLoadMessage] = useState("");
  const [swapping, setSwapping] = useState<number | null>(null);
  const [swapPending, setSwapPending] = useState(false);
  const [swapError, setSwapError] = useState("");
  const catalogPreview = !!catalogSwaps;
  const rowsBySection = workoutSections(rows, row => row.protocol);

  async function swap(row: ReviewRow, replacement: string) {
    if (!replacement || swapPending) return;
    setSwapPending(true);
    setSwapError("");
    try {
      const result = await previewWorkoutSwap(prescriptionId, row.libraryExerciseId, replacement);
      if (!result.row) { setSwapError(result.error ?? "Couldn’t swap the exercise."); return; }
      setRows(current => current.map(item => item.rowId === row.rowId
        ? { ...item, ...result.row, rowId: nextId } : item));
      setNextId(id => id + 1);
      setSwapping(null);
    } catch {
      setSwapError("Connection interrupted. Try the swap again.");
    } finally {
      setSwapPending(false);
    }
  }


  function addExercise() {
    if (!firstOption || rows.length >= 30) return;
    setRows((current) => [...current, {
      libraryExerciseId: firstOption.id,
      load: null,
      name: firstOption.name,
      notes: null,
      reason: "Added by coach during review.",
      reps: firstOption.default_rep_min,
      restSeconds: 75,
      rowId: nextId,
      sets: firstOption.default_set_min,
      loadPrescription: changedExerciseLoad(firstOption),
      ...(quality ? { protocol: defaultProtocol() } : {}),
    }]);
    setNextId((current) => current + 1);
  }

  function removeExercise(rowId: number) {
    if (rows.length === 1) return;
    setRows((current) => current.filter((row) => row.rowId !== rowId));
  }

  return (
    <form action={action} noValidate={!!demo} className={styles.reviewForm} onSubmit={event => {
      const { submitter } = event.nativeEvent as SubmitEvent;
      if (!(submitter instanceof HTMLButtonElement) || submitter.value !== "save-draft") return;
      event.preventDefault();
      // Keep the edited inputs visible when React would reset a submitted form.
      const form = new FormData(event.currentTarget, submitter);
      startTransition(() => action(form));
    }} onInvalidCapture={event => {
      let details = event.target instanceof HTMLElement ? event.target.closest("details") : null;
      while (details) { details.open = true; details = details.parentElement?.closest("details") ?? null; }
    }}>
      {quality && <input type="hidden" name="quality" value="yes"/>}
      <input type="hidden" name="draftRevision" value={revision}/>
      {!catalogPreview && <>      <section aria-labelledby="workout-equipment">
        <h3 id="workout-equipment">Equipment for this workout</h3>
        <p>{requiredEquipment.length ? requiredEquipment.map(type => type.replaceAll("_", " ")).join(", ")
          : equipmentKnown ? "Bodyweight only" : "Check the exercise list for equipment."}</p>
      </section>
      <div className={styles.reviewQuickActions}>
        <span>{scheduledDate}{scheduledTime && ` · ${scheduledTime}`} · {scheduledDuration ?? duration} min</span>
        {workoutNow && <button className={styles.action} disabled={pending} type="submit" name="intent" value="start" onClick={() => setIntent("start")}>
          {pending && intent === "start" ? "Starting…" : "Start Workout"}
        </button>}
        <button className={workoutNow ? styles.secondaryAction : styles.action} disabled={pending} type="submit" name="intent" value="assign" onClick={()=>setIntent("assign")}>{pending && intent==="assign" ? "Assigning…" : automaticTitle ? "Assign to Client" : "Assign workout"}</button>
      </div>

      </>}
      {state.message && <p className={`${styles.notice} ${state.status === "error" ? styles.error : ""}`} role="status">{state.message}</p>}
      {catalogPreview ? <>
        <div className={workspace.previewBlocks}>
          {rowsBySection.map(([label, section]) => <details className={workspace.previewBlock} key={label}>
            <summary><span>{label}<small>{section.length} {section.length === 1 ? "exercise" : "exercises"} · {Math.ceil(estimateWorkoutSeconds(section) / 60)} min</small></span>
              <span aria-hidden="true">⌄</span></summary>
            <ul>{section.map(row => <li key={row.rowId}>
              <div><strong>{row.name}</strong>
                <small>{protocolTarget(row.sets, row.reps, row.protocol, false)}{row.restSeconds ? ` · ${row.restSeconds}s rest` : ""}</small>
                {row.load != null ? <small>{startingLoadLabel(row.load, row.loadPrescription)}</small>
                  : row.loadPrescription?.calibrationRequired ? <small>Coach to set load</small> : null}
              </div>
              {!!catalogSwaps[row.libraryExerciseId]?.some(option => !rows.some(r => r.libraryExerciseId === option.id)) &&
                <button className={workspace.secondaryButton} type="button" disabled={swapPending || pending}
                  onClick={() => { setSwapping(swapping === row.rowId ? null : row.rowId); setSwapError(""); }}
                  aria-expanded={swapping === row.rowId} aria-label={`Swap ${row.name}`}>Swap</button>}
              {swapping === row.rowId && <label className={styles.field}>Replace {row.name}
                <select aria-label={`Replacement for ${row.name}`} value="" disabled={swapPending || pending}
                  onChange={event => void swap(row, event.target.value)}>
                  <option value="">Choose an exercise</option>
                  {catalogSwaps[row.libraryExerciseId]?.filter(option => !rows.some(r => r.libraryExerciseId === option.id))
                    .map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                </select>
              </label>}
            </li>)}</ul>
          </details>)}
        </div>
        {swapPending && <p role="status">Checking the replacement and starting load…</p>}
        {swapError && <p className={workspace.buildError} role="alert">{swapError}</p>}
      <section className={workspace.previewEquipment} aria-labelledby="workout-equipment">
        <h3 id="workout-equipment">Equipment for this workout</h3>
        <p>{requiredEquipment.length ? requiredEquipment.map(type => type.replaceAll("_", " ")).join(", ")
          : equipmentKnown ? "Bodyweight only" : "Check the exercise list for equipment."}</p>
      </section>
      <div className={workspace.previewActions}>
        {workoutNow && <button className={workspace.primaryButton} disabled={pending || swapPending} type="submit" name="intent" value="start" onClick={() => setIntent("start")}>
          {pending && intent === "start" ? "Starting…" : "Start workout"} <span aria-hidden="true">→</span>
        </button>}
        <button className={workoutNow ? workspace.secondaryButton : workspace.primaryButton} disabled={pending || swapPending} type="submit" name="intent" value="assign" onClick={() => setIntent("assign")}>
          {pending && intent === "assign" ? "Assigning…" : "Assign to client"}
        </button>
      </div>

      </> : <>
      <ol className={styles.draftOverview} aria-label="Workout at a glance">
        {rows.map((row, index) => {
          const block = programBlockLabel(row.protocol);
          const option = exerciseOptions.find(exercise => exercise.id === row.libraryExerciseId);
          const band = bandTarget(row, option);
          return <li key={row.rowId}>
            <div className={styles.exercisePrescription}>
              {block && block !== programBlockLabel(rows[index - 1]?.protocol) && <small>{block}</small>}
              <strong>{row.name}</strong>
              <span>{protocolTarget(row.sets, row.reps, row.protocol, false)}{row.load !== null ? ` · ${startingLoadLabel(row.load, row.loadPrescription)}` : band ? ` · ${band}` : ""}</span>
              {row.load === null && row.loadPrescription?.calibrationRequired && <small>Choose a load on the first set.</small>}
            </div>
          </li>;
        })}
      </ol>
      </>}
      <details className={styles.operationCard}>
        <summary>Schedule and coach notes</summary>
        <div className={styles.formColumns}>
          {automaticTitle ? <input type="hidden" name="title" value={title} /> :
            <div className={styles.field}><label htmlFor="review-title">Workout name</label><input defaultValue={title} id="review-title" maxLength={120} name="title" required /></div>}
          <div className={styles.field}><label htmlFor="review-date">Assign date</label><input defaultValue={scheduledDate} id="review-date" name="scheduledDate" required type="date" readOnly={!!bookingId || lockedSchedule} /></div>
          {scheduledTime && <label className={styles.field}>Time<input name="scheduledTime" type="time" defaultValue={scheduledTime} required readOnly={lockedSchedule} /></label>}
        </div>
        {scheduledDuration ? <>
          <input type="hidden" name="estimatedDurationMinutes" value={scheduledDuration} />
          <p className={styles.formHint}>Scheduled for {scheduledDuration} minutes · Current estimate {estimatedMinutes} minutes</p>
        </> : <div className={styles.field}><label htmlFor="review-duration">Workout duration (minutes)</label><input defaultValue={duration} id="review-duration" name="estimatedDurationMinutes" min={quality ? 15 : 20} max={180} required type="number" /></div>}
        <div className={styles.field}><label htmlFor="review-instructions">Coach instructions</label><textarea defaultValue={instructions} id="review-instructions" maxLength={4000} name="instructions" rows={3} /></div>

      </details>
      <details className={styles.operationCard}>
        <summary>{catalogPreview ? "Edit workout" : "Customize workout"}</summary>
      <div className={styles.exerciseHeader}><h3>Edit workout</h3><button className={styles.textAction} onClick={addExercise} type="button">+ Add exercise</button></div>
      <div className={styles.reviewList}>
        {rows.map((row, index) => {
          const block = showProgramBlocks ? programBlockLabel(row.protocol) : null;
          const option = exerciseOptions.find(exercise => exercise.id === row.libraryExerciseId);
          const requiresLoad = row.loadPrescription?.calibrationRequired === true ||
            ["weighted", "carry", "sled"].includes(option?.prescription_type ?? "");
          const sizes = [...new Set(weightCapabilities.filter(capability => option?.equipment_requirements?.includes(capability.type))
            .flatMap(capability => capability.sizesLb ?? []))].sort((a, b) => a - b);
          return <Fragment key={row.rowId}>
          {block && block !== programBlockLabel(rows[index - 1]?.protocol) && <h4>{block}</h4>}
          <fieldset className={styles.reviewRow}>
            <legend>{String(index + 1).padStart(2, "0")}</legend>
            <div className={`${styles.field} ${styles.reviewExercise}`}>
              <label htmlFor={`review-exercise-${row.rowId}`}>Exercise</label>
              <select defaultValue={row.libraryExerciseId} id={`review-exercise-${row.rowId}`} name="libraryExerciseId" required onChange={event => {
                const id = event.target.value;
                const fieldset = event.currentTarget.closest("fieldset")!;
                fieldset.querySelector<HTMLInputElement>('[name="exerciseLoad"]')!.value = "";
                setRows(current => current.map(ex => ex.rowId === row.rowId ? { ...ex, libraryExerciseId: id, name: exerciseOptions.find(option => option.id === id)?.name ?? ex.name, bandResistance: null, load: null, programmingSources: [], loadPrescription: changedExerciseLoad(exerciseOptions.find(option => option.id === id)) } : ex));
              }}>
                {exerciseOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </div>
            <div className={styles.field}><label htmlFor={`review-sets-${row.rowId}`}>Sets</label><input defaultValue={row.sets} id={`review-sets-${row.rowId}`} max={100} min={1} name="exerciseSets" required type="number" /></div>
            {quality && row.protocol && row.protocol.measurement !== "reps" ? <input type="hidden" name="exerciseReps" value="1"/> : <div className={styles.field}><label htmlFor={`review-reps-${row.rowId}`}>Reps</label><input defaultValue={row.reps} id={`review-reps-${row.rowId}`} max={1000} min={1} name="exerciseReps" required type="number" /></div>}
            {(["band", "bodyweight", "time", "distance"].includes(option?.prescription_type ?? "") || row.loadPrescription?.explanation === "Bodyweight") ? <div className={styles.field}><span>{option?.prescription_type === "band" ? "Band resistance" : "Bodyweight"}</span><input type="hidden" name="exerciseLoad" value=""/></div> : <div className={styles.field}><label htmlFor={`review-load-${row.rowId}`}>Load (lb){row.loadPrescription?.semantics === "each_hand" ? " per hand" : ""}</label><input defaultValue={loadInPounds(row.load, row.loadUnit) ?? ""} id={`review-load-${row.rowId}`} max={100000} min={0} name="exerciseLoad"
              aria-describedby={requiresLoad ? `review-load-help-${row.rowId}` : undefined} placeholder="Choose during workout" step="any" type="number" />
              {requiresLoad && <small id={`review-load-help-${row.rowId}`}>Set a starting load here or record it on the first set.
                {sizes.length > 0 && ` Confirmed equipment sizes: ${sizes.slice(0, 12).join(", ")}${sizes.length > 12 ? ", …" : ""} lb.`}
              </small>}
              {row.loadPrescription && <div>{row.loadPrescription.coachReviewRequired && <p role="alert">Pain was recorded. Review before assigning; no automatic progression.</p>}</div>}
            </div>}
            {option?.equipment_requirements?.includes("bands") ? <label className={styles.field}>Band resistance for {row.name}<input key={row.libraryExerciseId} defaultValue={bandTarget(row, option)} name="bandResistance" maxLength={120} /></label> : <input type="hidden" name="bandResistance" value=""/>}
            <div className={styles.reviewReason}><p>{protocolTarget(row.sets, row.reps, row.protocol, false)}</p><details><summary>Details / edit timing</summary>{row.loadPrescription && <p>{row.loadPrescription.explanation}</p>}
            <div className={styles.field}><label htmlFor={`review-reference-${row.rowId}`}>Coach-confirmed 1RM (lb, only for a percentage target)</label><input defaultValue={row.referenceLoadLb ?? ""} id={`review-reference-${row.rowId}`} name="referenceLoadLb" type="number" min="0.001" max="100000" step="0.001" />
              <button className={styles.textAction} type="button" onClick={event => {
                const fieldset = event.currentTarget.closest("fieldset")!;
                const number = (name: string) => Number(fieldset.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value);
                const exerciseId = fieldset.querySelector<HTMLSelectElement>('[name="libraryExerciseId"]')!.value;
                try {
                  const load = roundedPercentageLoad(number("referenceLoadLb"), number("protocol-percentageLoad"), exerciseOptions.find(e => e.id === exerciseId)?.equipment_requirements ?? [], weightCapabilities);
                  fieldset.querySelector<HTMLInputElement>('[name="exerciseLoad"]')!.value = String(load);
                  setLoadMessage(`Rounded down to a confirmed achievable load: ${load} lb. Review before assigning.`);
                } catch (error) { setLoadMessage(error instanceof Error ? error.message : "Confirm the reference and available sizes."); }
              }}>Calculate achievable percentage load</button>
            </div>
            <div className={styles.field}><label htmlFor={`review-rest-${row.rowId}`}>Rest seconds</label><input defaultValue={row.restSeconds ?? ""} id={`review-rest-${row.rowId}`} max={1800} min={quality ? 0 : 10} name="exerciseRest" type="number" /></div>
            <div className={`${styles.field} ${styles.reviewNotes}`}><label htmlFor={`review-notes-${row.rowId}`}>Notes</label><input defaultValue={poundsInText(row.notes ?? "")} id={`review-notes-${row.rowId}`} maxLength={1000} name="exerciseNotes" /></div>
            <div className={`${styles.field} ${styles.reviewReason}`}><label htmlFor={`review-reason-${row.rowId}`}>Why Ravoge selected it</label><input defaultValue={row.reason} id={`review-reason-${row.rowId}`} maxLength={1000} name="exerciseReason" /></div>
            <p className={styles.reviewReason}>Programming: {row.programmingSources?.length ? row.programmingSources.map(source => source.title).join("; ") : "Adapted from the exercise library; gym influences are listed above."}</p>
            {quality && <div className={styles.reviewProtocol}><WorkoutProtocolFields value={row.protocol} library={exerciseOptions} substitutions editEffort={false} onMeasurementChange={measurement => setRows(current => current.map(ex => ex.rowId === row.rowId ? { ...ex, reps: measurement === "reps" ? 8 : 1, protocol: { ...(ex.protocol ?? defaultProtocol()), measurement } } : ex))}/></div>}
            </details></div>
            <button aria-label={`Delete exercise ${index + 1}`} title={rows.length === 1 ? "Keep at least one exercise in the workout" : undefined} className={styles.removeAction} disabled={rows.length === 1} onClick={() => removeExercise(row.rowId)} type="button">Delete</button>
          </fieldset>
          </Fragment>;
        })}
      </div>
      </details>
      <div className={styles.reviewFooter}>
        {!demo && <button className={styles.secondaryAction} disabled={pending} type="submit" name="intent" value="save-draft" formNoValidate onClick={()=>setIntent("save-draft")}>{pending && intent==="save-draft" ? "Saving draft…" : "Save Draft"}</button>}

      </div>
      {loadMessage && <p role="status">{loadMessage}</p>}
    </form>
  );
}
