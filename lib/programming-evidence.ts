// Versioned, locally cached source summaries. No paid/live web lookup happens
// during generation. Refresh requires a reviewed source-cache revision, not
// trusting arbitrary web prose or silently declaring stale evidence current.
export const PROGRAMMING_EVIDENCE = {
  version:"curated-2026-12-10", reviewedAt:"2026-12-10", reviewAfter:"2027-03-10",
  liveWebResearch:false,
  principles:["Adapt progressive resistance training to goals, experience and recovery; never infer injury clearance.",
    "Manage session and weekly volume, allow recovery, and progress from recorded successful work rather than assumed capacity.",
    "Healthy-adult population guidance is not an individual diagnosis or a guarantee of fat loss from a workout."],
  sources:[{title:"ACSM 2026 resistance-training position stand: overview of reviews",url:"https://pubmed.ncbi.nlm.nih.gov/41843416/"},
    {title:"CDC adult physical activity recommendations",url:"https://www.cdc.gov/physical-activity-basics/guidelines/adults.html"},
    {title:"CDC older adult physical activity recommendations",url:"https://www.cdc.gov/physical-activity-basics/guidelines/older-adults.html"},
    {title:"Resistance exercise during dietary weight loss: systematic review and meta-analysis",url:"https://pubmed.ncbi.nlm.nih.gov/40909191/"},
    {title:"Exercise and body composition in postmenopausal women: systematic review and meta-analysis",url:"https://pubmed.ncbi.nlm.nih.gov/37388207/"}],
} as const;
export function programmingEvidence() { return {...PROGRAMMING_EVIDENCE,reviewDue:Date.now()>Date.parse(PROGRAMMING_EVIDENCE.reviewAfter)}; }

const goalGuidance = {
  fat_loss: "Keep resistance training as a core part of the week to support strength and lean tissue. Add aerobic work at a sustainable dose, counting outside activity. Use adherence, performance and optional trend measurements. Energy balance affects fat loss; do not prescribe a calorie target or promise a result.",
  muscle_gain: "Prioritize progressive resistance work for the target muscles. Build weekly hard-set volume from the client's established workload. Higher volume, such as about ten weekly sets per target muscle, can help healthy adults when tolerated. It is not an entry requirement. Keep aerobic work compatible with lifting recovery.",
  body_recomposition: "Prioritize progressive resistance exercise and preserve the main lifts while adding sustainable aerobic work. Use strength or rep trends and optional waist or body-composition measurements over time. Treat stable body weight as compatible with progress. Do not assume simultaneous muscle gain and fat loss or promise a deadline, particularly in already-trained clients.",
  mobility: "Practice controlled mobility related to the session and keep enough strength work to support usable range.",
} as const;

export function adultProgrammingGuidance(input: {
  goal: string; age?: number | null; experience: string; recentWorkoutDays?: number | null;
  frequency: number; needsRecovery: boolean;
}) {
  const isBuilding = input.experience === "beginner" || (input.recentWorkoutDays != null && input.recentWorkoutDays < input.frequency);
  return {
    goal: Object.hasOwn(goalGuidance, input.goal) ? goalGuidance[input.goal as keyof typeof goalGuidance] : undefined,
    weeklyActivity: "For general health, the adult benchmark is weekly aerobic activity equivalent to 150 minutes at moderate intensity plus at least two strengthening days. Count activity outside the gym. Build toward the benchmark from the person's current capacity and available days.",
    startingDose: input.needsRecovery ? "Reduce working volume and use stable, familiar movements and easy aerobic work. Do not add intensity or volume."
      : isBuilding ? "Start with straightforward movements and modest work. When two days are available, two full-body sessions are a practical starting structure. Build from short, repeatable aerobic sessions."
        : "Keep productive lifts and the training volume the client has demonstrated they can recover from. Layer additional volume, load, or aerobic time in gradually, using actual results and weekly availability.",
    ageContext: typeof input.age === "number" && input.age >= 65
      ? "Include appropriate balance practice alongside aerobic and strength work. Use fall history, confidence, and demonstrated ability to choose support and complexity."
      : "Use documented experience, recovery, symptoms and movement ability to choose dose and complexity. Do not assume low ability, menopause status, or a diagnosis from age or sex.",
  };
}
