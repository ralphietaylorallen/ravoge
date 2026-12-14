import {test} from "node:test";
import assert from "node:assert/strict";
import {demoIntake,demoStorageKey,newDemoData,sampleExercises,toDemoWorkout} from "../../lib/demo-state.ts";

test("blank demo intake can advance using disclosed sample assumptions, while entered age and goal are retained",()=>{
  const skipped=demoIntake({});assert.equal(skipped.context.age,35);assert.ok(skipped.assumptions.some(s=>s.includes("age")));
  const entered=demoIntake({age:["68"],primaryGoal:["mobility"],experienceLevel:["intermediate"],recentWorkoutDays:["0"],trainingFrequencyGoal:["2"],sessionDurationMinutes:["30"]});
  assert.equal(entered.context.age,68);assert.equal(entered.goal,"mobility");assert.equal(entered.context.recentWorkoutDays,0);assert.equal(entered.frequency,2);assert.equal(entered.duration,30);assert.equal(entered.assumptions.length,0);
});
test("demo state is namespaced to organization and owner; sample results never invent performed work",()=>{
  assert.notEqual(demoStorageKey("a","owner"),demoStorageKey("b","owner"));assert.notEqual(demoStorageKey("a","owner"),demoStorageKey("a","other"));
  const a=newDemoData(),b=newDemoData();a.intake.age=["65"];assert.deepEqual(b.intake,{});
  const workout=toDemoWorkout(sampleExercises(),"Test",30,"mobility");assert.equal(workout.status,"assigned");assert.ok(workout.exercises.every(e=>e.workout_sets.every(s=>s.completed_at===null&&s.actual_reps===null)));
});
