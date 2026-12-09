import { CoachWorkoutLibrary, type LibraryQuery } from "@/components/coach-workout-library";

export default async function OwnerCoachUploadsPage({ searchParams }: { searchParams: Promise<LibraryQuery> }) {
  return <CoachWorkoutLibrary role="owner" query={await searchParams} />;
}
