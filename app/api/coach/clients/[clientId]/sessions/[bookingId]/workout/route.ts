import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { getActiveMembership, getVerifiedUser } from "@/lib/auth";
import { localDateInTimeZone } from "@/lib/timezone";
import { createGeneratedWorkoutDraft } from "@/lib/create-workout-draft";
export const maxDuration=60;
export const runtime="nodejs";
export const dynamic="force-dynamic";
const UUID=/^[0-9a-f-]{36}$/i;
const reply=(body:Record<string,string | boolean>,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(request:Request,{params}:{params:Promise<{clientId:string;bookingId:string}>}) {
  const origin=request.headers.get("origin"), host=request.headers.get("x-forwarded-host")??request.headers.get("host");
  if(origin&&(!URL.canParse(origin)||new URL(origin).host!==host))return reply({error:"Open Ravoge directly to prepare this session."},403);
  const {supabase,userId}=await getVerifiedUser();
  if(!userId)return reply({error:"Sign in again to prepare the session."},401);
  const membership=await getActiveMembership(userId,supabase);
  if(membership?.role!=="coach")return reply({error:"Only an active Coach can prepare a session workout."},403);
  const {clientId,bookingId}=await params;
  if(![clientId,bookingId].every(id=>UUID.test(id)))return reply({error:"Session unavailable."},404);
  const booking = await supabase.from("bookings").select("starts_at,timezone").eq("id", bookingId)
    .eq("organization_id", membership.organization_id).eq("coach_user_id", userId).eq("client_user_id", clientId)
    .abortSignal(AbortSignal.timeout(5000)).maybeSingle();
  if (booking.error) return reply({error:"The appointment could not be loaded. Try again."},503);
  if (!booking.data) return reply({error:"Session unavailable."},404);
  const body = await request.json().catch(() => null);
  const replaceDraftId = typeof body?.replaceDraftId === "string" && UUID.test(body.replaceDraftId) ? body.replaceDraftId : undefined;
  const sessionDate = localDateInTimeZone(booking.data.starts_at, booking.data.timezone);
  const dayOfSession = !!replaceDraftId && sessionDate === localDateInTimeZone(new Date(), booking.data.timezone);
  const result=await createGeneratedWorkoutDraft({clientId,bookingId,sessionDate,replaceDraftId,dayOfSession,requireGymProgramming:true,organizationId:membership.organization_id,supabase,userId});
  if(!result.ok)return reply({error:result.message,requiresIntakeReview:result.intakeReviewRequired === true, needsBirthYear:result.needsBirthYear === true},result.status);
  revalidatePath(`/coach/clients/${clientId}/sessions/${bookingId}`);
  revalidatePath(`/coach/clients/${clientId}`);
  return reply({url:result.workoutId ? `/coach/clients/${clientId}/workouts/${result.workoutId}` : `/coach/clients/${clientId}/prescriptions/${result.prescriptionId}`},201);
}
