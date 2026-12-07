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
