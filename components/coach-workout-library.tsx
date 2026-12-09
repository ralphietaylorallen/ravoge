import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { DashboardShell, dashboardStyles as styles } from "@/components/dashboard-shell";
import { CoachWorkoutUpload } from "@/components/coach-workout-upload";
import { requireRole } from "@/lib/auth";

export type LibraryQuery = { page?: string; file?: string; blockPage?: string; error?: string };
const PAGE_SIZE = 30;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const pageNumber = (value?: string) => Math.max(1, Math.min(10_000_000, Math.trunc(Number(value)) || 1));

async function setSharing(uploadId: string, share: boolean) {
  "use server";
  const { membership, supabase } = await requireRole("owner");
  const { data, error } = await supabase.rpc("set_coach_workout_import_sharing", {
    gym_id: membership.organization_id, upload_id: uploadId, share,
  });
  const path = "/owner/training-library/coach-uploads";
  if (error || data !== true) redirect(`${path}?file=${encodeURIComponent(uploadId)}&error=sharing`);
  revalidatePath(path);
  redirect(`${path}?file=${encodeURIComponent(uploadId)}`);
}

function Pager({ current, count, href, label }: { current: number; count: number; href: (page: number) => string; label: string }) {
  return <nav aria-label={label} className={styles.accessActions}>
    {current > 1 && <Link className={styles.secondaryAction} href={href(current - 1)}>Previous</Link>}
    {current * PAGE_SIZE < count && <Link className={styles.secondaryAction} href={href(current + 1)}>Next</Link>}
  </nav>;
}

export async function CoachWorkoutLibrary({ role, query }: { role: "owner" | "coach"; query: LibraryQuery }) {
  const { membership, supabase, userId } = await requireRole(role);
  const owner = role === "owner";
  const gymId = membership.organization_id;
  const path = owner ? "/owner/training-library/coach-uploads" : "/coach/profile/workout-library";
  const back = owner ? "/owner/training-library" : "/coach/profile";
  const current = pageNumber(query.page);
  const blockPage = pageNumber(query.blockPage);
  const uploadId = query.file && UUID.test(query.file) ? query.file : null;
  const select = "id,coach_user_id,filename,row_count,matched_count,shared_at";
  const uploadQuery = supabase.from("coach_workout_imports").select(select, { count: "exact" }).eq("organization_id", gymId);
  if (!owner) uploadQuery.eq("coach_user_id", userId);
  const [organization, profile, uploads, selected] = await Promise.all([
    supabase.from("organizations").select("name").eq("id", gymId).single(),
    supabase.from("profiles").select("full_name,preferred_name").eq("id", userId).single(),
    uploadQuery.order("activated_at", { ascending: false }).order("id").range((current - 1) * PAGE_SIZE, current * PAGE_SIZE - 1),
    uploadId ? supabase.from("coach_workout_imports").select(select).eq("organization_id", gymId).eq("id", uploadId).maybeSingle() : null,
  ]);
  const imports = uploads.data ?? [];
  const file = selected?.data;
  const coachIds = [...new Set([...imports, ...(file ? [file] : [])].map(source => source.coach_user_id))];
  const [coaches, blocks] = await Promise.all([
    owner && coachIds.length ? supabase.from("profiles").select("id,preferred_name,full_name").in("id", coachIds) : null,
    file ? supabase.from("coach_workout_import_rows").select("ordinal,content").eq("import_id", file.id).order("ordinal")
      .range((blockPage - 1) * PAGE_SIZE, blockPage * PAGE_SIZE - 1) : null,
  ]);
  const coachNames = new Map(coaches?.data?.map(coach => [coach.id, coach.preferred_name || coach.full_name]) ?? []);
  const listHref = (page: number) => `${path}?page=${page}`;
  const detailHref = (block: number) => `${listHref(current)}&file=${file?.id}&blockPage=${block}`;

  return <DashboardShell role={role} gymName={organization.data?.name ?? "Ravoge gym"}
    name={profile.data?.preferred_name ?? profile.data?.full_name ?? (owner ? "Owner" : "Coach")}>
    <div className={styles.pageHeading}>
      <h2>{owner ? "Coach workout uploads" : "My workout library"}</h2>
      <Link className={styles.secondaryAction} href={back}>{owner ? "Training library" : "Coach profile"}</Link>
    </div>

    {!owner && <CoachWorkoutUpload />}
    <section className={`${styles.panel} ${styles.workspaceSection}`}>
      <h3>{owner ? "Uploaded by coaches" : "Your uploaded workouts"}</h3>
      <p>{owner ? "These files guide the coach who uploaded them. Open a file to review it and choose whether it can also guide gym-wide generation." :
        "Your uploads guide workouts you generate for your clients. The owner can review them and choose whether to share them with the gym."}</p>
      {uploads.error ? <p role="alert">The workout library could not be loaded. Refresh this page to try again.</p> :
        imports.length ? <ul className={styles.credentialList}>{imports.map(source => <li key={source.id}>
          <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
            <Link href={`${listHref(current)}&file=${source.id}#workout-import`}>{source.filename}</Link>
            <small>{[
              owner ? (coachNames.get(source.coach_user_id) ?? "Coach") : null,
              `${source.row_count} blocks saved`,
              `${source.matched_count} usable in generation`,
              source.shared_at ? "Shared with gym" : "Coach only",
            ].filter(Boolean).join(" · ")}</small>
          </div>
        </li>)}</ul> : <p className={styles.empty}>No workout files uploaded yet.</p>}
      <Pager current={current} count={uploads.count ?? 0} href={listHref} label="Workout upload pages" />
    </section>

    {uploadId && <section className={`${styles.panel} ${styles.workspaceSection}`} id="workout-import">
      {file ? <>
        <h3 style={{ overflowWrap: "anywhere" }}>{file.filename}</h3>
        {query.error === "sharing" && <p role="alert">Sharing could not be updated. Try again.</p>}
        {owner && file.matched_count > 0 && <form action={setSharing.bind(null, file.id, !file.shared_at)}>
          <p>{file.shared_at ? "Recognized exercise and style details are available to gym-wide generation." :
            "Share the recognized exercises and programming style with the gym’s workout generator."}</p>
          <button className={styles.secondaryAction}>{file.shared_at ? "Stop gym-wide sharing" : "Share with gym"}</button>
        </form>}
        {file.matched_count === 0 && <p>Ravoge saved this file but found no exercises from its catalog. Use full exercise names to make more workouts available in generation.</p>}
        {blocks?.error ? <p role="alert">These workout blocks could not be loaded. Refresh this page to try again.</p> :
          <ul className={styles.credentialList}>{blocks?.data?.map(row => <li key={row.ordinal}>
            <div style={{ minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.content.text}</div>
          </li>)}</ul>}
        <Pager current={blockPage} count={file.row_count} href={detailHref} label="Workout block pages" />
      </> : <p role="alert">This workout file is unavailable.</p>}
    </section>}
  </DashboardShell>;
}
