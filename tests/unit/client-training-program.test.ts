import assert from "node:assert/strict";
import test from "node:test";
import { buildClientTrainingProgram, programSession, programSessionDecision, readClientTrainingProgram } from "../../lib/client-training-program.ts";
import { adultProgrammingGuidance } from "../../lib/programming-evidence.ts";

const intake = {
  startsOn: "2026-12-07", goal: "mobility" as const, sessionsPerWeek: 2, sessionMinutes: 45,
  preferredDays: ["Wednesday", "Monday"], experience: "beginner", recentWorkoutDays: 0,
  recovery: 2, soreness: 4, sleepQuality: 2, stress: 4,
};

test("an intake stores three four-week phases and day templates with a specific session time budget", () => {
  const plan = buildClientTrainingProgram(intake);
  assert.deepEqual(readClientTrainingProgram({ trainingProgram: JSON.parse(JSON.stringify(plan)) }), plan);
  assert.deepEqual(plan.phases.map(phase => phase.weeks), [4, 4, 4]);
  assert.match(plan.phases[0].progression, /low training dose/);
  assert.match(plan.phases[1].progression, /controlled range/);
  const first = programSession(plan, "2026-12-07");
  const second = programSession(plan, "2026-12-09", [], true);
  const phaseTwo = programSession(plan, "2027-01-04");
  const final = programSession(plan, "2027-02-24");
  assert.equal(first.day, 1);
  assert.equal(second.day, 2);
  assert.notEqual(first.emphasis, second.emphasis);
  assert.deepEqual([phaseTwo.phase, phaseTwo.week, phaseTwo.weekInPhase], [2, 5, 1]);
  assert.deepEqual([final.phase, final.week, final.day, final.sessionNumber], [3, 12, 2, 24]);
  assert.equal(final.reassess, true);
  assert.equal(Object.values(first.blockMinutes).reduce((sum, minutes) => sum + minutes, 0), 45);
});

test("completed sessions advance unscheduled emphasis while redrafting does not", () => {
  const plan = buildClientTrainingProgram({ ...intake, preferredDays: [] });
  assert.equal(programSession(plan, "2026-12-09").day, 1);
  assert.equal(programSession(plan, "2026-12-09", ["2026-12-09"]).day, 1);
  assert.equal(programSession(plan, "2026-12-09", ["2026-12-08"]).day, 2);
  assert.equal(programSession(plan, "2026-12-14", ["2026-12-08"]).day, 1);
  assert.equal(programSession(plan, "2026-12-12", [], true).day, 2);
});

test("intakes select a goal-specific weekly split while new or under-recovered clients start with preparation", () => {
  const trained = { ...intake, goal: "muscle_gain" as const, sessionsPerWeek: 3, experience: "intermediate",
    recentWorkoutDays: 3, recovery: 4, soreness: 2, sleepQuality: 4, stress: 2 };
  const plan = buildClientTrainingProgram(trained);
  assert.equal(plan.adaptation, "hypertrophy");
  assert.equal(plan.weeklySessions[0], "Upper body · push and pull");
  assert.equal(buildClientTrainingProgram({ ...trained, recovery: 1 }).adaptation, "preparation");
  const update = buildClientTrainingProgram({ ...trained, recovery: 1, startsOn: "2026-12-20", previousProgram: plan });
  assert.equal(update.startsOn, plan.startsOn);
  assert.equal(update.adaptation, plan.adaptation);
  const override = buildClientTrainingProgram({ ...trained, coachSelectedAdaptation: "strength_power", startsOn: "2026-12-20", previousProgram: plan });
  assert.equal(override.adaptation, "strength_power");
  assert.equal(override.startsOn, "2026-12-20");
});

test("the calendar chooses the phase and actual readiness limits the workout dose", () => {
  const plan = buildClientTrainingProgram(intake);
  const accumulation = programSession(plan, "2027-01-04");
  assert.equal(accumulation.phaseKind, "accumulation");
  assert.equal(programSessionDecision(accumulation, { loggedWork: false }).mode, "hold");
  assert.equal(programSessionDecision(accumulation, { loggedWork: true }).mode, "progress");
  assert.equal(programSessionDecision(accumulation, { loggedWork: true, recentReports: [{ hoursAgo: 24, painFlags: 0, missedSets: 1, adjustedSets: 0 }] }).mode, "hold");
  const mostRecent = { hoursAgo: 12, painFlags: 0, missedSets: 0, adjustedSets: 0 };
  const painReport = { hoursAgo: 60, painFlags: 1, missedSets: 0, adjustedSets: 0 };
  assert.equal(programSessionDecision(accumulation, { loggedWork: true, recentReports: [mostRecent, painReport] }).mode, "recover");
  assert.equal(programSessionDecision(accumulation, { loggedWork: true, recentReports: [mostRecent, { ...painReport, hoursAgo: 80 }] }).mode, "progress");
  const soreness = programSessionDecision(accumulation, { loggedWork: true, readiness: { hasPain: false, answers: [4, 4, 2, 4, 4] } });
  assert.equal(soreness.mode, "recover");
  assert.equal(soreness.effortCeiling, 6);
  assert.equal(programSessionDecision(programSession(plan, "2027-02-24"), { loggedWork: true }).mode, "recover");
});

test("recomposition combines goals while age alone does not change the starting dose", () => {
  const plan = buildClientTrainingProgram({ ...intake, goal: "body_recomposition", experience: "advanced",
    recovery: 4, soreness: 2, sleepQuality: 4, stress: 2, recentWorkoutDays: 2 });
  assert.equal(plan.adaptation, "body_composition");
  assert.match(plan.phases[0].objective, /muscle while supporting fat loss/);

  const client = { goal: "body_recomposition", experience: "advanced", recentWorkoutDays: 3, frequency: 3, needsRecovery: false };
  const trained = adultProgrammingGuidance({ ...client, age: 32 });
  assert.deepEqual(adultProgrammingGuidance({ ...client, age: 58 }), trained);
  assert.match(adultProgrammingGuidance({ ...client, age: 58, experience: "beginner" }).startingDose, /modest work/);
  assert.match(adultProgrammingGuidance({ ...client, age: 70 }).ageContext, /balance practice/);
  assert.match(adultProgrammingGuidance({ ...client, age: 32, needsRecovery: true }).startingDose, /Reduce working volume/);
  assert.match(trained.goal ?? "", /strength or rep trends/);
});
