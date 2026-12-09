import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
export class IntakeReviewRequired extends Error {
  constructor() {
    super("Review the updated intake and confirm its restrictions below.");
  }
}

export class TrainingIntakeMissing extends Error {
  constructor() {
    super("Complete the client’s intake before generating.");
  }
}

export function parseTrainingSession(raw:unknown){
  const body=raw as {readiness?:unknown;painNote?:unknown;painReviewed?:unknown};
  if(!body||!Array.isArray(body.readiness)||body.readiness.length!==5||body.readiness.some(n=>!Number.isInteger(n)||n<1||n>5))throw new Error("Answer today’s five questions before generating.");
  const painNote=typeof body.painNote==="string"?body.painNote.trim():"";
  if(painNote.length>1000)throw new Error("Keep the pain update under 1,000 characters.");
  if((painNote||body.readiness[2]<=2)&&body.painReviewed!==true)throw new Error("Review today’s discomfort and update any needed intake restrictions.");
  return {answers:body.readiness as number[],painNote};
}
export async function prepareTrainingSession(supabase:SupabaseClient,clientId:string,raw:unknown,workoutId:string|null=null){
  const session=parseTrainingSession(raw);
  const intakeId = await trainingIntakeReview(supabase, clientId, raw);
  const {data:id,error}=await supabase.rpc("submit_training_readiness",{target_client_user_id:clientId,target_workout_id:workoutId,responses:session.answers,pain_note:session.painNote||null});
  if(error||typeof id!=="string")throw new Error("Today’s answers could not be saved. Refresh and try again.");
  const {error:reviewError}=await supabase.rpc("review_training_readiness",{target_checkin_id:id,decision:"accepted",response:"Coach requested a new draft after entering today’s five readiness answers. Adapt to current readiness; all intake and injury restrictions remain enforced."});
  if(reviewError)throw new Error("Today’s check-in could not be confirmed. Try again.");
  await confirmTrainingIntake(supabase, intakeId);
}

async function trainingIntakeReview(supabase: SupabaseClient, clientId: string, raw: unknown) {
  const { data, error } = await supabase.rpc("get_workout_generation_readiness", { target_client_user_id: clientId });
  if (error) throw new Error("The client’s intake could not be loaded. Try again.");
  if (typeof data?.intakeId !== "string") throw new TrainingIntakeMissing();
  if (!data.needsSafetyReview) return null;
  if ((raw as { intakeReviewed?: unknown })?.intakeReviewed !== true) {
    throw new IntakeReviewRequired();
  }
  return data.intakeId as string;
}

async function confirmTrainingIntake(supabase: SupabaseClient, intakeId: string | null) {
  if (!intakeId) return;
  const { error } = await supabase.rpc("confirm_intake_generation_safety", { target_intake_id: intakeId });
  if (error) throw new Error("Review the updated intake restrictions before generating.");
}

export async function prepareWithoutDailyCheckin(supabase: SupabaseClient, clientId: string, raw: unknown) {
  const form = raw as { painNote?: unknown; readiness?: unknown };
  if (typeof form?.painNote === "string" && form.painNote.trim() ||
      Array.isArray(form?.readiness) && form.readiness[2] > 0 && form.readiness[2] <= 2) {
    throw new Error("Save the check-in so today’s discomfort can be reviewed.");
  }
  await confirmTrainingIntake(supabase, await trainingIntakeReview(supabase, clientId, raw));
}
