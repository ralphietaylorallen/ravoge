import { programRecoveryFinish } from "./programming-library.ts";
import { programBlockLabel } from "./client-training-program.ts";
import { blockFocusForEmphasis, workoutBlockLibrary } from "./workout-block-library.ts";
import { workoutVariation } from "./workout-variation.ts";
import type { GenerationInput } from "./workout-generation.ts";

type BlockName = keyof typeof workoutBlockLibrary;
type Candidate = GenerationInput["candidates"][number];

export function matchWorkoutBlocks(input: GenerationInput, aliases: ReadonlyMap<string, string>, finisherOptions: string[]) {
  const session = input.programSession;
  const focus = session && blockFocusForEmphasis[session.emphasis];
  if (!session || !focus || !finisherOptions.length) return [];

  const names = new Map(input.candidates.flatMap(candidate => candidate.canonicalName && aliases.has(candidate.id)
    ? [[candidate.canonicalName, candidate] as const] : []));
  const sourced = new Set(input.references.flatMap(reference => reference.segments?.flatMap(segment => segment.exerciseIds)
    ?? reference.rawStyle?.exerciseIds ?? reference.exercises.flatMap(row => row.libraryExerciseId ?? [])));
  const logged = new Set((input.history ?? []).filter(workout => workout.status === "completed").flatMap(workout =>
    workout.exercises.flatMap(row => row.id && row.performance && row.performance.recorded > row.performance.problematic ? [row.id] : [])));
  const recent = (input.recentDrafts ?? []).map(draft => ({
    ids: new Set(draft.exercises.map(row => row.libraryExerciseId)),
    warmup: new Set(draft.exercises.filter(row => programBlockLabel(row.protocol) === "Warm-up & mobility")
      .map(row => row.libraryExerciseId)),
  }));
  const variation = workoutVariation(input);
  const recovery = session.decision?.mode === "recover" || session.reassess || session.phaseKind === "transition";
  const setupScore = (candidate: Candidate) => recovery ? (candidate.difficulty === "beginner" ? 3 : -3) : 0;

  function rank(bucket: BlockName) {
    return workoutBlockLibrary[bucket].filter(block => block.focus === focus).flatMap(block => {
      const candidates = block.movements.flatMap(name => names.get(name) ?? []);
      if (candidates.length !== 3 || candidates.some(candidate => !candidate.loadRuleSupported && !sourced.has(candidate.id))) return [];
      const score = candidates.reduce((sum, candidate, index) => {
        const anchor = bucket === "strength" && index === 0;
        const repeatCost = recent.reduce((total, draft, i) => total + (draft.ids.has(candidate.id) ? Math.max(1, 3 - i) : 0), 0);
        return sum + (sourced.has(candidate.id) ? 2 : 0) + setupScore(candidate)
          + (anchor && logged.has(candidate.id) ? 4 : 0) - (anchor ? 0 : repeatCost);
      }, 0);
      const ids = candidates.map(candidate => candidate.id);
      const warmupKey = bucket === "mobility" ? ids.slice(0, 2).sort().join("|") : "";
      const repeatPairCost = warmupKey && recent.some(draft => ids.slice(0, 2).every(id => draft.warmup.has(id))) ? 4 : 0;
      return [{ ids, keys: candidates.map(candidate => aliases.get(candidate.id)!), warmupKey,
        score: score - repeatPairCost + variation(bucket, block.movements) / 4 }];
    }).sort((left, right) => right.score - left.score);
  }

  const strength = rank("strength");
  const mobility = rank("mobility");
  const accessories = rank("accessory");
  type RankedBlock = typeof strength[number];
  type Combination = { strength: RankedBlock; mobility: RankedBlock; accessory: RankedBlock; finisherKey: string; lineup: string };
  const overlaps = (first: RankedBlock, second: RankedBlock) => first.ids.some(id => second.ids.includes(id));
  const finishers = finisherOptions.flatMap(key => {
    const candidate = input.candidates.find(candidate => aliases.get(candidate.id) === key);
    return candidate && (candidate.loadRuleSupported || sourced.has(candidate.id)) ? [{ key, id: candidate.id }] : [];
  });

  function bestCombination(prior?: Combination): Combination | undefined {
    // Prefer a different opening and accessory block for the second option while
    // keeping an alternative when the client's compatible pool is small.
    const preps = prior ? mobility.map(block => ({ ...block,
      score: block.score - (block.warmupKey === prior.mobility.warmupKey ? 4 : 0),
    })).sort((a, b) => b.score - a.score) : mobility;
    const extras = prior ? accessories.map(block => ({ ...block,
      score: block.score - (block.ids.every(id => prior.accessory.ids.includes(id)) ? 2 : 0),
    })).sort((a, b) => b.score - a.score) : accessories;
    const finishes = prior ? [...finishers.filter(row => row.key !== prior.finisherKey),
      ...finishers.filter(row => row.key === prior.finisherKey)] : finishers;
    if (!preps.length || !extras.length || !finishes.length) return undefined;

    let best: Combination | undefined;
    let bestScore = -Infinity;
    for (const main of strength) {
      if (main.score + preps[0].score + extras[0].score <= bestScore) break;
      for (const prep of preps) {
        if (main.score + prep.score + extras[0].score <= bestScore) break;
        if (overlaps(main, prep)) continue;
        for (const accessory of extras) {
          const score = main.score + prep.score + accessory.score;
          if (score <= bestScore) break;
          if (overlaps(main, accessory) || overlaps(prep, accessory)) continue;
          const ids = [...main.ids, ...prep.ids, ...accessory.ids];
          for (const finisher of finishes) {
            if (ids.includes(finisher.id) || recent.some(draft => draft.ids.size === ids.length + 1
              && draft.ids.has(finisher.id) && ids.every(id => draft.ids.has(id)))) continue;
            const lineup = [...ids, finisher.id].sort().join("|");
            if (lineup === prior?.lineup) continue;
            best = { strength: main, mobility: prep, accessory, finisherKey: finisher.key, lineup };
            bestScore = score;
            break;
          }
        }
      }
    }
    return best;
  }

  const first = bestCombination();
  const alternate = first && bestCombination(first);
  return [first, alternate].flatMap(option => option ? [option] : []).map(({ strength, mobility, accessory, finisherKey }) => ({
    mobility: { warmup: mobility.keys.slice(0, 2), strengthPrimer: mobility.keys[2] },
    strength: { anchor: strength.keys[0], complementary: strength.keys[1], technique: strength.keys[2] },
    accessory: accessory.keys,
    finisher: { exerciseKey: finisherKey, cooldownOnly: programRecoveryFinish(session) },
  }));
}
