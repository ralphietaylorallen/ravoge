import { TrainerWorkoutPage } from "@/components/trainer-workout-page";

export default async function Page({ params, searchParams }: {
  params: Promise<{ clientId: string; workoutId: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const { mode } = await searchParams;
  return <TrainerWorkoutPage params={params} role="coach" mode={mode} />;
}
