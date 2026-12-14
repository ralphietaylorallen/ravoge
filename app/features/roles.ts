export const roles = {
  owner: {
    label: "Owner",
    hook: "See how your gym is running.",
    overview: "See what’s booked, what’s completed, and who’s training from the owner dashboard.",
    screen: "Owner dashboard",
    alt: "Ravoge Owner Today screen showing scheduled and completed sessions, active coaches, and weekly appointment counts.",
    details: [
      "Track today’s bookings and spot gaps in the schedule.",
      "See coach activity and client participation in gym reports.",
      "Review booked session value and coach compensation.",
    ],
  },
  coach: {
    label: "Coach",
    hook: "Build around the client in front of you.",
    overview: "See who’s up next and generate a workout around that client’s intake, goals, available equipment, and training history.",
    screen: "Coach Today",
    alt: "Ravoge Coach Today screen showing Sarah’s upcoming session, the day’s schedule, and shortcuts for starting or planning workouts.",
    details: [
      "Open the client’s program from Today.",
      "Review the generated workout, then start or assign it.",
      "Plan upcoming sessions for the same client.",
    ],
  },
  client: {
    label: "Client",
    hook: "Know what’s next. See how you did.",
    overview: "Open the workout your coach assigned and see your results on your profile when you finish.",
    screen: "Client Profile",
    alt: "Sarah’s Ravoge Client Profile showing a full-body workout, a completion score of 94 out of 100, and a sleep score of 87 out of 100.",
    details: [
      "Find your current workout and latest completion score.",
      "Log sleep, nutrition, and activity in My Day.",
      "Reopen completed workouts and their reports from your history.",
    ],
  },
} as const;

export type FeatureRole = keyof typeof roles;
export const featureRoles = Object.keys(roles) as FeatureRole[];

export function findFeatureRole(role: string): FeatureRole | undefined {
  return featureRoles.find(key => key === role);
}
