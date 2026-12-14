"use server";

import { requireRole } from "@/lib/auth";

export async function confirmWorkoutBirthYear(clientId: string, _previous: { saved: boolean; error?: string }, form: FormData) {
  const { membership, supabase } = await requireRole("coach");
  const year = String(form.get("birthYear") ?? "");
  if (!/^\d{4}$/.test(year) || form.get("adultConfirmed") !== "on") {
    return { saved: false, error: "Enter the birth year and confirm the client is 18 or older." };
  }
  const { error } = await supabase.rpc("confirm_workout_birth_year", {
    target_organization_id: membership.organization_id, target_client_user_id: clientId, confirmed_year: Number(year),
  });
  if (error) return { saved: false, error: error.message.includes("already has a birth year")
    ? "The intake already has a birth year. Open Intake to correct it." : "Could not confirm that birth year. Check the year and try again." };
  return { saved: true };
}
