# Ravoge coach workouts and catalog generator cutover

The production target is Ravoge, Supabase project `kqdnljafaiohlijbgfld` and Netlify site `c1bf03e6-2657-40fe-9584-f265ab9c2b94`. Verify both identities again before applying migrations or deploying. The changes here are for review. The cutover requires staging verification of both migrations, then a coordinated database and application release so old web builds and workers never resume generation on the retired RPCs.

## Application changes

Workout Now opens the assigned-client picker, then Strength or Cardio setup. The coach chooses a duration and three to five sections. The same catalog RPC generates Workout Now, booked sessions, planned dates, and durable plan batches. Queued dates are input-only and are safe to run with the catalog worker. Deploy the updated worker before resuming a batch. The Owner Demo uses labeled sample workouts and keeps its practice data in the browser.

The generator uses the client's saved intake and review, approved catalog metadata, gym inventory and facilities, and that client's completed workout logs. It calculates starting loads from a comparable completed lift or a relevant saved intake anchor when supported by an approved load rule. Unknown loads stay blank. Historical documents and reference-derived objects no longer feed new generation. Legacy application generation modules and the demo generation endpoint were removed. Old completion, saved-preview, and rotation functions are removed. The existing slot reservation wrappers are private to the catalog engine. Legacy draft approval dependencies remain until the historical records have been detached.

Coach-led results archive a detailed report and publish a separate client summary on Send score. A repeated send updates the same summary. Coach-only workouts, prescriptions, and reports use the existing authorization model with added visibility rules. A published six-week progress report excludes the private workout detail. Existing completed and client-led sessions retain their prior visibility.

## Approved catalog inventory

Read-only production counts on December 14, 2026. These are distinct active catalog slugs per section before client and equipment filtering. A movement can belong to more than one section.

| Section | Approved candidates | Gap to 200 |
| --- | ---: | ---: |
| Warm up | 27 | 173 |
| Strength | 38 | 162 |
| Accessories | 23 | 177 |
| Core | 8 | 192 |
| Conditioning | 19 | 181 |
| Mobility | 22 | 178 |

## Dry-run data inventory and release controls

The December 14 read-only inventory found 126 gym library items with active reference flags and derived signatures, 12 candidate unpublished machine drafts, and 3 saved-preview rotation counters. It found zero library review rows, zero prescriptions with a direct source-review reference, zero coach imports and import rows, zero gym programming profiles, zero pending or running plan dates, and zero objects in buckets named for training, programming, references, or workouts. Six completed workout reports were present. Aggregate counts are a baseline, not a list approved for deletion. Raw gym library items are also displayed in the Owner training library, so classify each by ownership and use before removal.

1. Run the inventory below on a staging copy. Freeze legacy workers before counting. Export the exact typed identifiers of candidate rows and confirm provenance and references. Use the approved list for any later deletion. Bucket-name discovery is a first pass. Compare storage keys against explicit document references and check Netlify worker queues separately.
2. Export and compare existing coach-authored, assigned, in-progress, and completed workout plans and report snapshots. Verify title, block, exercise, targets, actual results, score, and history access. For each preserved draft that still reads a live source, snapshot the exact data and exercise identifiers needed for review and approval before removing its source. Preserve coach uploads and reviewed originals until their ownership and non-generation use are established.
3. Rehearse only manifest-listed deletions in a rollback transaction on staging. Compare counts and content hashes for the preserved records before and after. Re-run the catalog lifecycle test and open preserved dated reports during the rehearsal. Include a test for a coach-saved draft that used a legacy gym reference.
4. Obtain explicit authorization for the named production target and final manifest before deleting any live data or objects. Use the same checks after execution. The application cutover does not delete source records automatically.

```sql
begin transaction read only;
select 'raw reference signatures' as item,count(*) from public.training_library_items
  where reference_signature<>'{}'::jsonb
union all select 'saved preview counters',count(*) from private.saved_workout_planner_rotations
union all select 'queued plan dates',count(*) from public.workout_plan_dates where status in ('pending','running')
union all select 'coach workout imports',count(*) from public.coach_workout_imports
union all select 'coach workout import rows',count(*) from public.coach_workout_import_rows
union all select 'gym programming profiles',count(*) from public.gym_programming_profiles
union all select 'legacy library review references',count(distinct source_training_review_id) from public.generated_prescriptions
union all select 'workout reports to preserve',count(*) from public.workout_session_reports;

select p.id,p.status,p.engine_version
from public.generated_prescriptions p
where p.status in ('draft','discarded') and p.engine_version<>'prescription-v0.4-catalog'
  and p.workout_assignment_id is null and p.approved_at is null and not p.coach_modified
  and not (p.generation_context ?| array['coachDraft','draftSavedAt','preparedBookingId','plannedDate','plannedTime','previousSlot'])
  and not exists(select 1 from public.workout_assignments w where w.source_prescription_id=p.id)
  and not exists(select 1 from public.workout_plan_dates d where d.prescription_id=p.id)
order by p.id;

select bucket_id,count(*) from storage.objects
where bucket_id ~* 'training|programming|reference|workout' group by bucket_id order by bucket_id;
rollback;
```
