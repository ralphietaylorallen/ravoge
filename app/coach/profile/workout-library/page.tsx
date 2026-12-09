import { CoachWorkoutLibrary, type LibraryQuery } from "@/components/coach-workout-library";

export default async function CoachWorkoutLibraryPage({ searchParams }: { searchParams: Promise<LibraryQuery> }) {
  return <CoachWorkoutLibrary role="coach" query={await searchParams} />;
}
