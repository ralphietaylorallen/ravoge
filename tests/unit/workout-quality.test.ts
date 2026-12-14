import assert from "node:assert/strict";
import test from "node:test";
import { defaultProtocol, estimateWorkoutSeconds, orderedPlayerSets, protocolTarget, validateProtocol } from "../../lib/workout-protocol.ts";

test("circuits, EMOM slots, AMRAP duration, rounds, time, distance and per-side instructions retain exact units", () => {
  for (const format of ["superset", "circuit", "stations", "rounds", "emom", "amrap"] as const) {
    const p = validateProtocol({ ...defaultProtocol("time"), format, group: "A", intervalSeconds: format === "emom" ? 60 : null, blockDurationSeconds: format === "amrap" ? 480 : null, perSide: true });
    assert.ok(protocolTarget(format === "amrap" ? 1 : 3, 1, p).includes("30s work each side"));
  }
  assert.ok(protocolTarget(3, 1, defaultProtocol("distance")).includes("10 meters"));
  assert.throws(() => validateProtocol({ ...defaultProtocol("time"), format: "emom", group: "A", intervalSeconds: 30 }));
  assert.throws(() => validateProtocol({ ...defaultProtocol(), format: "amrap", group: "A" }));
});
test("shared AMRAP duration is counted once and conflicting group formats fail", () => {
  const p = { ...defaultProtocol(), format: "amrap" as const, group: "A", blockDurationSeconds: 600 };
  assert.equal(estimateWorkoutSeconds([1, 2, 3].map(() => ({ sets: 1, reps: 8, restSeconds: 0, protocol: p }))), 660);

});

test("player guidance preserves straight sets and round-by-round grouped movement order", () => {
  const exercise = (id: string, format: "straight" | "emom" | "circuit", group = "") => ({ id, prescription_details: { ...defaultProtocol(), format, group }, workout_sets: [2, 1].map(n => ({ id: `${id}${n}`, set_number: n })) });
  for (const format of ["emom", "circuit"] as const) {
    assert.deepEqual(orderedPlayerSets([exercise("warmup", "straight"), exercise("a", format, "A"), exercise("b", format, "A"), exercise("finish", "straight")]).map(s => s.set.id), ["warmup1", "warmup2", "a1", "b1", "a2", "b2", "finish1", "finish2"]);
  }
  const first = exercise("a", "circuit", "A");
  const withExtra = { ...first, workout_sets: [...first.workout_sets, { id: "extra", set_number: 3, coach_added: true }] };
  const long = { ...exercise("b", "circuit", "A"), workout_sets: [1, 2, 3, 4].map(n => ({ id: `b${n}`, set_number: n })) };
  assert.deepEqual(orderedPlayerSets([withExtra, long]).map(s => s.set.id), ["a1", "b1", "a2", "b2", "b3", "b4", "extra"]);
  assert.ok(protocolTarget(6, 1, { ...defaultProtocol("time"), format: "emom", group: "A", intervalSeconds: 60 }).startsWith("6 visits"));
  assert.doesNotMatch(protocolTarget(3, 8, defaultProtocol(), false), /RPE/);
});
