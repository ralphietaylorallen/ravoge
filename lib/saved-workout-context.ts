import type { WeightCapability } from "./equipment-weights";
import type { TrainingFocus } from "./training-focus";

// Historical drafts retain the context and source summaries they were saved with.
export type SavedWorkoutContext = {
  goal: string;
  secondaryGoal: string | null;
  experience: string;
  frequency: number;
  duration: number;
  trainingFocus?: TrainingFocus | null;
  equipment: string[];
  candidates: { id: string }[];
  references: { title: string }[];
  restrictions: { tags: string[]; hasInjuries: boolean; hasPain: boolean; hasLimitations: boolean };
  weightCapabilities?: WeightCapability[];
  publishedCount?: number;
  gymProfile?: { version: number } | null;
  knowledgeCounts?: { referenceEnabled?: number };
  bodyComposition: Record<string, number | null>;
  targets: Record<string, number>;
  facilities?: { type: string; length: number; unit: string }[];
};

export type HistoricalWorkoutEvidence = {
  mode?: string;
  cacheHit: boolean;
  sources: { id: string; url: string; title: string; retrievedAt: string; publishedAt?: string | null;
    applicability: string; recommendations: string[]; limitations: string[] }[];
};

export type HistoricalWorkoutProvenance = {
  gymPercentage: number;
  gymBouts: number;
  totalBouts: number;
  rows: { referenceId?: string | null; segmentKey?: string | null; adaptation: string; substitutionReason?: string | null }[];
};

export type HistoricalCoachReview = {
  goalSupport: string;
  weeklyPlan: { day: number; focus: string }[];
  injuryAdaptations: string[];
  progression: string;
  regression: string;
  unresolvedQuestions: string[];
};
