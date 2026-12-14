import type { DailyTrainingContext } from "./training-day-context.ts";
import type { WorkoutProtocol } from "./workout-protocol.ts";

export const PROGRAM_EXERCISE_COUNT = 10;
const WEEK = 7 * 86_400_000;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const focuses = {
  fat_loss: "Strength retention and aerobic capacity",
  muscle_gain: "Muscle growth",
  body_recomposition: "Build or maintain muscle while supporting fat loss",
  mobility: "Controlled range of motion and strength",
  strength: "Build repeatable strength and force production",
  general_fitness: "Build full-body strength and aerobic fitness",
  conditioning: "Improve sustainable aerobic work",
  athletic_performance: "Build strength and conditioning for athletic performance",
} as const;
type Goal = keyof typeof focuses;
export function isTrainingProgramGoal(value: unknown): value is Goal {
  return typeof value === "string" && Object.hasOwn(focuses, value);
}
export const TRAINING_ADAPTATIONS = {
  preparation: "GPP / Preparation",
  body_composition: "Body composition",
  hypertrophy: "Hypertrophy",
  strength_power: "Strength / Power",
} as const;
type Adaptation = keyof typeof TRAINING_ADAPTATIONS;
type Emphasis = "Full body" | "Full body · squat emphasis" | "Full body · hinge emphasis" |
  "Upper body · push and pull" | "Lower body · squat and hinge" | "Squat and upper pull" |
  "Hinge and upper push" | "Unilateral work and trunk stability" | "Mobility and aerobic recovery";
type PhaseKind = "foundation" | "accumulation" | "intensification";
const adaptationObjectives: Record<Adaptation, string> = {
  preparation: "Movement control, joint tolerance, and repeatable training",
  body_composition: focuses.fat_loss,
  hypertrophy: focuses.muscle_gain,
  strength_power: "Strength and force production with repeatable technique",
};
const adaptationGoal: Record<Goal, Adaptation> = {
  fat_loss: "body_composition", muscle_gain: "hypertrophy", body_recomposition: "body_composition", mobility: "preparation",
  strength: "strength_power", general_fitness: "preparation", conditioning: "body_composition", athletic_performance: "strength_power",
};
const adaptationProgression: Record<Adaptation, string> = {
  preparation: "Progress technique and controlled range before adding reps, then small load or total work increases when tolerated.",
  body_composition: "Build repeatable full-body work. Progress reps, sets, and sustainable density before heavier loading or more unilateral work.",
  hypertrophy: "Use stable main lifts and controlled accessories. Progress repetitions and manageable volume before adding load.",
  strength_power: "Prioritize the main lift and adequate rest. Progress load or intent with technically consistent performance, then add targeted work if useful.",
};
export function isTrainingAdaptation(value: unknown): value is Adaptation {
  return typeof value === "string" && Object.hasOwn(TRAINING_ADAPTATIONS, value);
}
type Phase = { name: string; weeks: 4; objective: string; progression: string; kind?: PhaseKind };

export type ClientTrainingProgram = {
  version: 1;
  startsOn: string;
  goal: Goal;
  adaptation?: Adaptation;
  adaptationReason?: string;
  coachSelectedAdaptation?: Adaptation;
  sessionsPerWeek: number;
  sessionMinutes: number;
  preferredDays: string[];
  phases: [Phase, Phase, Phase];
  weeklySessions: Emphasis[];
};

export function buildClientTrainingProgram(input: {
  startsOn: string;
  goal: Goal;
  sessionsPerWeek: number;
  sessionMinutes: number;
  preferredDays: string[];
  experience: string;
  recentWorkoutDays: number | null;
  recovery: number | null;
  soreness: number | null;
  sleepQuality: number | null;
  stress: number | null;
  coachSelectedAdaptation?: Adaptation;
  previousProgram?: ClientTrainingProgram | null;
}): ClientTrainingProgram {
  const startLow = input.experience === "beginner" || (input.recentWorkoutDays ?? 0) < input.sessionsPerWeek
    || (input.recovery ?? 3) <= 2 || (input.soreness ?? 3) >= 4 || (input.sleepQuality ?? 3) <= 2 || (input.stress ?? 3) >= 4;
  const previous = input.previousProgram;
  const retained = previous?.goal === input.goal && previous.coachSelectedAdaptation === input.coachSelectedAdaptation
    && isTrainingAdaptation(previous.adaptation) ? previous : null;
  const adaptation = input.coachSelectedAdaptation ?? retained?.adaptation ?? (startLow ? "preparation" : adaptationGoal[input.goal]);
  const adaptationReason = input.coachSelectedAdaptation ? "The coach selected the current training emphasis."
    : retained?.adaptationReason ? retained.adaptationReason
    : startLow ? "Recent training exposure, experience, or recovery favors a preparation block first."
    : input.goal === "mobility" ? "The client’s goal prioritizes controlled range and movement tolerance."
    : "The client’s current training exposure supports their goal-specific emphasis.";
  const weeklySessions: Emphasis[] = input.sessionsPerWeek === 1 ? ["Full body"]
    : adaptation === "hypertrophy" && input.sessionsPerWeek >= 3
      ? ["Upper body · push and pull", "Lower body · squat and hinge", "Full body"]
      : adaptation === "strength_power"
        ? ["Squat and upper pull", "Hinge and upper push", "Unilateral work and trunk stability"]
        : ["Full body · squat emphasis", "Full body · hinge emphasis", "Unilateral work and trunk stability"];
  while (weeklySessions.length < input.sessionsPerWeek) {
    weeklySessions.push("Mobility and aerobic recovery");
    if (weeklySessions.length < input.sessionsPerWeek) weeklySessions.push("Full body");
  }
  const startsOn = previous?.goal === input.goal && (!previous.adaptation || previous.adaptation === adaptation)
    ? previous.startsOn : input.startsOn;
  const objective = input.goal === "mobility" && adaptation === "preparation" ? focuses.mobility
    : !input.coachSelectedAdaptation && (adaptation === adaptationGoal[input.goal] || input.goal === "conditioning")
      ? focuses[input.goal] : adaptationObjectives[adaptation];
  return {
    version: 1, startsOn, goal: input.goal, adaptation, adaptationReason,
    ...(input.coachSelectedAdaptation ? { coachSelectedAdaptation: input.coachSelectedAdaptation } : {}),
    sessionsPerWeek: input.sessionsPerWeek, sessionMinutes: input.sessionMinutes,
    preferredDays: DAYS.filter(day => input.preferredDays.includes(day)),
    weeklySessions: weeklySessions.slice(0, input.sessionsPerWeek),
    phases: [
      { kind: "foundation", name: "Foundation", weeks: 4, objective, progression: startLow
        ? "Start at a low training dose. Establish repeatable technique and a workload the client can recover from."
        : "Establish repeatable baseline work and confirm the client can recover at the planned frequency." },
      { kind: "accumulation", name: "Accumulation", weeks: 4, objective, progression: adaptationProgression[adaptation] },
      { kind: "intensification", name: "Intensification & transition", weeks: 4, objective, progression: adaptation === "preparation"
        ? "Build movement control and tolerance. Increase load only after repeatable execution; reduce volume and reassess in week 12."
        : "Develop the phase’s output through load, intent, or execution when recorded performance and recovery support it. Reduce volume and reassess in week 12." },
    ],
  };
}

export function readClientTrainingProgram(customFields: unknown): ClientTrainingProgram | null {
  const plan = (customFields as { trainingProgram?: ClientTrainingProgram } | null)?.trainingProgram;
  if (plan?.version !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(plan.startsOn) || !Number.isFinite(Date.parse(plan.startsOn))
      || !Array.isArray(plan.phases) || plan.phases.length !== 3 || !Array.isArray(plan.weeklySessions)
      || plan.phases.some(phase => phase?.weeks !== 4 || typeof phase.name !== "string"
        || typeof phase.objective !== "string" || typeof phase.progression !== "string")
      || !Number.isInteger(plan.sessionMinutes) || plan.sessionMinutes < 20 || plan.sessionMinutes > 180
      || plan.weeklySessions.some(session => typeof session !== "string")
      || !Number.isInteger(plan.sessionsPerWeek) || plan.sessionsPerWeek < 1 || plan.sessionsPerWeek > 7
      || plan.weeklySessions.length !== plan.sessionsPerWeek || !Array.isArray(plan.preferredDays)) return null;
  return plan;
}

export function programSession(plan: ClientTrainingProgram, date: string, completedDates: string[] = [], plannedAhead = false) {
  const elapsed = Math.max(0, Date.parse(date) - Date.parse(plan.startsOn));
  const week = Math.min(12, Math.floor(elapsed / WEEK) + 1);
  const phaseIndex = Math.floor((week - 1) / 4);
  const weekInPhase = (week - 1) % 4 + 1;
  const weekStart = Date.parse(plan.startsOn) + Math.floor(elapsed / WEEK) * WEEK;
  // An approved draft or repeated Generate click never advances the session.
  const completed = completedDates.filter(day => Date.parse(day) >= weekStart && day < date).length;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const startWeekday = new Date(`${plan.startsOn}T00:00:00Z`).getUTCDay();
  const preferredOrder = [...plan.preferredDays].sort((a, b) =>
    (DAYS.indexOf(a) - startWeekday + 7) % 7 - (DAYS.indexOf(b) - startWeekday + 7) % 7);
  const preferred = preferredOrder.length === plan.sessionsPerWeek ? preferredOrder.indexOf(DAYS[weekday]) + 1 : 0;
  const daysIntoWeek = Math.floor((Date.parse(date) - weekStart) / (WEEK / 7));
  const calendarSlot = Math.max(1, Math.floor(daysIntoWeek * plan.sessionsPerWeek / 7) + 1);
  const day = preferred || (plannedAhead ? calendarSlot : Math.min(plan.sessionsPerWeek, completed + 1));
  return {
    phase: phaseIndex + 1,
    week,
    weekInPhase,
    day,
    sessionNumber: (week - 1) * plan.sessionsPerWeek + day,
    sessionsPerWeek: plan.sessionsPerWeek,
    emphasis: plan.weeklySessions[day - 1],
    adaptation: plan.adaptation,
    adaptationReason: plan.adaptationReason,
    phaseName: week === 12 ? "Deload & reassessment" : plan.phases[phaseIndex].name,
    phaseKind: week === 12 ? "transition" as const : plan.phases[phaseIndex].kind ?? (["foundation", "accumulation", "intensification"] as const)[phaseIndex],
    objective: plan.phases[phaseIndex].objective,
    instruction: plan.phases[phaseIndex].progression,
    reassess: week === 12,
    blockMinutes: programBlockMinutes(plan.sessionMinutes),
  };
}
type SessionDecision = { mode: "establish" | "hold" | "progress" | "recover"; reason: string; effortCeiling: number };
export type ProgramSession = ReturnType<typeof programSession> & { decision?: SessionDecision };

export function programSessionDecision(session: ProgramSession, evidence: {
  readiness?: { answers: number[]; hasPain: boolean } | null;
  recentReports?: { hoursAgo: number; painFlags: number; missedSets: number; adjustedSets: number }[];
  loggedWork: boolean;
  dailyContext?: DailyTrainingContext;
}): SessionDecision {
  if (session.reassess) return { mode: "recover", reason: "This is the scheduled deload and reassessment week.", effortCeiling: 6 };
  const recent = evidence.recentReports?.find(report => report.hoursAgo >= 0 && report.hoursAgo <= 72);
  if (evidence.readiness?.hasPain || evidence.readiness?.answers.some(score => score > 0 && score < 3) || (recent?.painFlags ?? 0) > 0) {
    return { mode: "recover", reason: "Today’s check-in or a recent session indicates that the coach should review a lighter dose.", effortCeiling: 6 };
  }
  if (evidence.dailyContext?.daysUntilSession === 0) {
    const poorSleep = evidence.dailyContext.sleep.filter(entry => entry.daysAgo <= 2 && entry.score < 60).length >= 2;
    const strenuousOutsideTraining = evidence.dailyContext.activity.some(entry =>
      entry.daysAgo === 0 && entry.minutes >= 45 && (entry.effort ?? 0) >= 8);
    if (poorSleep || strenuousOutsideTraining) return { mode: "recover", effortCeiling: 5,
      reason: poorSleep ? "Recent sleep logs favor a lighter session." : "Logged strenuous activity today favors a lighter session." };
  }
  if (!evidence.loggedWork || (recent?.missedSets ?? 0) > 0 || (recent?.adjustedSets ?? 0) > 0) {
    return { mode: "hold", reason: evidence.loggedWork ? "A recent session included missed or adjusted work."
      : "There is no completed set data to justify progressing the prescription.", effortCeiling: 7 };
  }
  return session.phaseKind === "foundation"
    ? { mode: "establish", reason: "Keep the baseline repeatable and progress control or technique first.", effortCeiling: 7 }
    : { mode: "progress", reason: "Consider progressing one variable only where the matching exercise’s logged targets and recovery support it.", effortCeiling: 8 };
}

export function programBlockMinutes(minutes: number) {
  const warmup = Math.round(minutes * 0.17);
  const finisher = Math.round(minutes * 0.12);
  const blockA = Math.ceil((minutes - warmup - finisher) / 2);
  return { warmup, blockA, blockB: minutes - warmup - blockA - finisher, finisher };
}

export const PROGRAM_BLOCKS = ["Warm-up & mobility", "Block A", "Block B", "Finisher"] as const;

export function programBlockLabel(protocol?: WorkoutProtocol | null) {
  if (!protocol) return null;
  switch (protocol.block) {
    case "warmup":
    case "preparation": return PROGRAM_BLOCKS[0];
    case "power":
    case "strength": return PROGRAM_BLOCKS[1];
    case "accessory": return PROGRAM_BLOCKS[2];
    default: return PROGRAM_BLOCKS[3];
  }
}
