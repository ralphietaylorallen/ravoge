import Link from "next/link";

import { BookingList, type BookingListItem } from "@/components/booking-list";
import { CancelBookingForm } from "@/components/schedule-forms";
import { PreworkoutCheckin } from "@/components/preworkout-checkin";
import { DashboardShell, dashboardStyles as styles } from "@/components/dashboard-shell";
import { bookingWorkoutSlot } from "@/lib/coach-workday";
import { clientWorkoutBrief } from "@/lib/client-workout-brief";
import { requireRole } from "@/lib/auth";
import { getProfileThumbnailUrl as getProfileImageUrl } from "@/lib/profile-images";

export default async function ClientSchedulePage() {
  const { membership, supabase, userId } = await requireRole("client");
  const [{ data: profile }, { data: organization }, { data: bookingRows }, { data: workouts }] = await Promise.all([
    supabase.from("profiles").select("full_name,preferred_name").eq("id", userId).single(),
    supabase.from("organizations").select("name,address").eq("id", membership.organization_id).single(),
    supabase.from("bookings").select("id,coach_user_id,starts_at,ends_at,timezone,status,session_type").eq("organization_id", membership.organization_id).eq("client_user_id", userId).order("starts_at", { ascending: false }).limit(100),
    supabase.from("workout_assignments").select("id,coach_user_id,scheduled_date,scheduled_time,workout_exercises(exercise_name,prescription_details,sort_order)").eq("organization_id", membership.organization_id).eq("client_user_id", userId).in("status", ["assigned","in_progress"]).order("scheduled_date").limit(150),
  ]);
  const coachByBooking = new Map((bookingRows ?? []).map(booking => [booking.id, booking.coach_user_id]));
  const coachIds = [...new Set((bookingRows ?? []).map((row: { coach_user_id: string }) => row.coach_user_id))];
  const { data: coaches } = coachIds.length ? await supabase.from("profiles").select("id,full_name,preferred_name,avatar_path").in("id", coachIds) : { data: [] };
  const coachMap = new Map((coaches ?? []).map((row: { id: string; full_name: string; preferred_name: string | null; avatar_path: string | null }) => [row.id, row]));
  const imageMap = new Map(await Promise.all((coaches ?? []).map(async (row: { id: string; avatar_path: string | null }) => [row.id, await getProfileImageUrl(supabase, row.avatar_path)] as const)));
  const bookings: BookingListItem[] = (bookingRows ?? []).map((row: { id: string; coach_user_id: string; starts_at: string; ends_at: string; timezone: string; status: string; session_type: string }) => ({ coachName: coachMap.get(row.coach_user_id)?.preferred_name || coachMap.get(row.coach_user_id)?.full_name || "Coach", coachPhotoUrl: imageMap.get(row.coach_user_id), endsAt: row.ends_at, gymAddress: organization?.address, gymName: organization?.name ?? "Ravoge gym", id: row.id, startsAt: row.starts_at, status: row.status, timezone: row.timezone, sessionType: row.session_type }));
  const currentTime = new Date().getTime();
  const upcoming = bookings.filter((booking) => booking.status === "scheduled" && Date.parse(booking.startsAt) >= currentTime).sort((a,b) => Date.parse(a.startsAt)-Date.parse(b.startsAt));
  const past = bookings.filter((booking) => booking.status !== "scheduled" || Date.parse(booking.startsAt) < currentTime);
  const [{ data: questions }, { data: checkins }] = await Promise.all([
    supabase.from("organization_preworkout_questions").select("position,question_text,scale_min,scale_max").eq("organization_id", membership.organization_id).order("position"),
    supabase.from("preworkout_checkins").select("booking_id").eq("organization_id", membership.organization_id).eq("client_user_id", userId).not("booking_id", "is", null),
  ]);
  const intakeBookings = upcoming.filter((booking) => booking.sessionType === "Intake");
  const intakeQuestionsReady = questions?.length === 8 && questions.every((question) => question.question_text && !/^Question\s+\d+$/i.test(question.question_text.trim()) && question.scale_min !== null && question.scale_max !== null);
  return <DashboardShell compact gymName={organization?.name ?? "Ravoge gym"} name={profile?.preferred_name || profile?.full_name || "Client"} role="client">
    <div className={styles.pageHeading}><div><p className={styles.eyebrow}>Your training</p><h1 className={styles.clientHeading}>Schedule</h1></div><Link className={styles.action} href="/client/book">Book session</Link></div>
    <section className={styles.workspaceSection}><div className={styles.sectionHeading}><div><p className={styles.eyebrow}>Upcoming</p><h3>Scheduled sessions</h3></div></div><BookingList bookings={upcoming} empty="No upcoming sessions." perspective="client" clientActions={(booking) => {
      const slot = bookingWorkoutSlot({ starts_at: booking.startsAt, timezone: booking.timezone });
      const matches = (workouts ?? []).filter(workout => workout.coach_user_id === coachByBooking.get(booking.id) && workout.scheduled_date === slot.date && workout.scheduled_time?.slice(0,5) === slot.time.slice(0,5));
      const workout = matches.length === 1 ? matches[0] : null;
      const brief = workout && clientWorkoutBrief([...workout.workout_exercises].sort((a,b) => a.sort_order-b.sort_order));
      return <div>{booking.sessionType !== "Intake" && <p>{brief ? <><strong>{brief.label}</strong> · {brief.highlights}{brief.bring && <> · {brief.bring}</>} <Link href={`/client/workouts/${workout!.id}`}>View workout</Link></> : "Workout plan will appear here after your coach assigns it."}</p>}
        <div className={styles.manageBooking}><Link className={styles.secondaryAction} href={`/client/book?reschedule=${booking.id}`}>Reschedule</Link><CancelBookingForm bookingId={booking.id} /></div>
      </div>;
    }} /></section>
    {intakeQuestionsReady ? intakeBookings.map((booking) => <PreworkoutCheckin bookingId={booking.id} key={booking.id} questions={questions} previousCount={(checkins ?? []).filter((checkin) => checkin.booking_id === booking.id).length} />) : intakeBookings.length > 0 && <p className={styles.empty}>Your Coach will complete your intake with you. Your gym has not yet configured the optional Client session questions.</p>}
    <section className={styles.workspaceSection}><div className={styles.sectionHeading}><div><p className={styles.eyebrow}>History</p><h3>Past &amp; cancelled</h3></div></div><BookingList bookings={past} empty="No session history yet." perspective="client" /></section>
  </DashboardShell>;
}
