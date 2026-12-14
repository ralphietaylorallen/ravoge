import { WorkoutNowPage, type WorkoutNowQuery } from "@/components/workout-now-page";
export default function CoachWorkoutNowPage(props: { searchParams: Promise<WorkoutNowQuery> }) {
  return <WorkoutNowPage {...props} role="coach" />;
}
