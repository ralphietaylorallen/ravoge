import assert from "node:assert/strict";
import test from "node:test";
import { coachWorkoutHistory, projectCoachWorkoutHistory } from "../../lib/coach-workout-history.ts";

test("saved and approved edits preserve current programming preferences without turning earlier drafts into performance", () => {
  const squat = { libraryExerciseId: "squat-uuid", sets: 3, reps: 8, restSeconds: 80, notes: "private notes", load: 125 };
  const row = { ...squat, libraryExerciseId: "row-uuid" };
  const press = { ...squat, libraryExerciseId: "press-uuid" };
  const baseline = [squat, row];
  const recent = { status: "assigned", original_recommendation: baseline, final_prescription: [{ ...squat, reps: 6 }, press],
    coach_draft: { exercises: [{ ...squat, reps: 12 }, row] } };
  const earlier = { status: "draft", original_recommendation: baseline, final_prescription: baseline,
    coach_draft: { exercises: [{ ...squat, reps: 10 }, { ...row, reps: 11 }] } };
  const history = coachWorkoutHistory([recent, { ...earlier, status: "discarded" }, earlier, { ...earlier, coach_draft: null }]);
  assert.equal(history.length, 2);
  assert.deepEqual(history.map(session => session.source), ["approved_workout", "saved_draft"]);
  const projected = projectCoachWorkoutHistory(history, new Map([["squat-uuid", "exercise_1"], ["row-uuid", "exercise_2"]]));
  assert.equal(projected.length, 1);
  assert.deepEqual(projected[0].changes.map(change => [change.exerciseKey, change.action, change.dose?.reps]), [["exercise_1", "adjusted", 6], ["exercise_2", "removed", undefined]]);
  assert.doesNotMatch(JSON.stringify(projected), /uuid|notes|125|exercise_3/);
});

test("an edit to a repeated exercise survives the other rows and reaches the model with its block and occurrence", () => {
  const movement = { libraryExerciseId: "dead-bug", sets: 2, restSeconds: 30 };
  const warmup = { ...movement, reps: 8, protocol: { block: "warmup", format: "straight" } };
  const cooldown = { ...movement, reps: 6, protocol: { block: "cooldown", format: "straight" } };
  const repeatedWarmup = { ...warmup, reps: 5 };
  const original = [warmup, repeatedWarmup, cooldown];
  const history = coachWorkoutHistory([{ status: "draft", original_recommendation: original, final_prescription: null,
    coach_draft: { exercises: [{ ...warmup, reps: 7 }, { ...repeatedWarmup, reps: 4 }, { ...cooldown, reps: 3 }] } }]);
  const projected = projectCoachWorkoutHistory(history, new Map([["dead-bug", "exercise_1"]]));
  assert.deepEqual(projected[0].changes.map(change => [change.exerciseKey, change.block, change.occurrence, change.dose?.reps]),
    [["exercise_1", "warmup", 1, 7], ["exercise_1", "warmup", 2, 4], ["exercise_1", "cooldown", 1, 3]]);
  assert.doesNotMatch(JSON.stringify(projected), /dead-bug/);
});
