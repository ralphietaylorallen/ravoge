-- Add catalog movements used by the reusable mobility and accessory blocks.
with movements(slug, name, pattern, equipment, constraints, purposes, laterality, muscles, cue) as (values
  ('seated-ankle-rock', 'Seated Ankle Rock', 'unilateral', '{}', '{knee_flexion}', '{mobility,preparation}', 'unilateral', '{calves}', 'Use a stable seat and move the knee forward only as far as the heel stays down comfortably.'),
  ('supported-hamstring-rock', 'Supported Hamstring Rock', 'hinge', '{}', '{hinge,balance}', '{mobility,preparation}', 'unilateral', '{hamstrings}', 'Hold a stable support and make a small hip hinge with one heel a little forward.'),
  ('supported-adductor-rock', 'Supported Adductor Rock', 'unilateral', '{}', '{hinge,knee_flexion,balance}', '{mobility,preparation}', 'unilateral', '{adductors}', 'Hold a stable support and shift gently toward the bent leg without forcing range.'),
  ('supported-squat-rock', 'Supported Squat Rock', 'squat', '{}', '{knee_flexion,balance}', '{mobility,preparation}', 'bilateral', '{quadriceps,glutes,calves}', 'Hold a stable support and explore a shallow, comfortable squat.'),
  ('split-stance-ankle-rock', 'Supported Split-stance Ankle Rock', 'unilateral', '{}', '{knee_flexion,balance}', '{mobility,preparation}', 'unilateral', '{calves}', 'With a hand on the wall, shift gently into the front ankle while keeping the heel grounded.'),
  ('standing-hip-circle', 'Standing Hip Circle', 'unilateral', '{}', '{knee_flexion,balance}', '{mobility,preparation}', 'unilateral', '{hip_rotators}', 'Use stable hand support and trace a small, controlled circle with the knee.'),
  ('wall-forearm-slide', 'Wall Forearm Slide', 'vertical_push', '{}', '{vertical_push,overhead}', '{mobility,preparation}', 'bilateral', '{serratus_anterior}', 'Slide the forearms a short distance up the wall without arching the back.'),
  ('standing-scapular-glide', 'Standing Scapular Glide', 'horizontal_pull', '{}', '{horizontal_push}', '{mobility,preparation}', 'bilateral', '{upper_back}', 'Keep the elbows relaxed as the shoulder blades glide through a comfortable range.'),
  ('supported-shoulder-reach', 'Supported Shoulder Reach', 'vertical_push', '{bench}', '{vertical_push,overhead,hinge}', '{mobility,preparation}', 'bilateral', '{lats,serratus_anterior}', 'Rest the hands on a stable bench and shift slightly back within a comfortable range.'),
  ('wall-scapular-clock', 'Wall Scapular Clock', 'horizontal_push', '{}', '{horizontal_push,wrist_load}', '{mobility,preparation}', 'unilateral', '{serratus_anterior,upper_back}', 'Keep light hand contact and make small reaches without shrugging.'),
  ('supine-serratus-reach', 'Supine Serratus Reach', 'horizontal_push', '{}', '{horizontal_push,supine}', '{mobility,preparation}', 'unilateral', '{serratus_anterior}', 'Lie comfortably and reach a small distance toward the ceiling without rotating the trunk.'),
  ('prone-t-raise', 'Prone T Raise', 'horizontal_pull', '{}', '{horizontal_push,rotation}', '{accessory,stability}', 'bilateral', '{rear_deltoids,upper_back}', 'Keep the neck relaxed and raise the arms a short distance without shrugging.'),
  ('wall-scapular-push-up', 'Wall Scapular Push-up', 'horizontal_push', '{}', '{horizontal_push,wrist_load}', '{accessory,stability}', 'bilateral', '{serratus_anterior}', 'Keep the elbows straight and move only through the shoulder blades.'),
  ('supported-single-leg-calf-raise', 'Supported Single-leg Calf Raise', 'unilateral', '{}', '{balance}', '{accessory,stability}', 'unilateral', '{calves}', 'Use stable hand support and rise and lower under control.'),
  ('wall-tibialis-raise', 'Wall Tibialis Raise', 'unilateral', '{}', '{balance}', '{accessory,stability}', 'bilateral', '{tibialis_anterior}', 'Lean lightly against a wall and lift the forefeet while keeping the heels down.')
), added as (
  insert into public.exercise_library (
    slug, name, movement_pattern, primary_quality, difficulty, equipment_requirements, contraindication_tags,
    purposes, laterality, measurement, default_rep_min, default_rep_max, default_set_min, default_set_max,
    primary_muscles, coach_cue
  )
  select slug, name, pattern, 'general_fitness', 'beginner', equipment::text[], constraints::text[],
    purposes::text[], laterality, 'reps', 5, case when 'accessory'=any(purposes::text[]) then 15 else 10 end,
    1, 3, muscles::text[], cue from movements
  on conflict (slug) where organization_id is null do nothing
  returning id
)
insert into public.exercise_load_rules (exercise_id, version, prescription_type, weight_semantics, explanation)
select id, 1, 'bodyweight', 'none', 'Use a comfortable controlled range and coach-approved support as specified.'
from added
union all
select e.id, 1, 'bodyweight', 'none', 'Use a comfortable controlled range and coach-approved support as specified.'
from movements m join public.exercise_library e on e.slug=m.slug and e.organization_id is null
on conflict (exercise_id, version) where organization_id is null do nothing;

update public.exercise_library set purposes=purposes||array['preparation']
where organization_id is null and slug in ('prone-w-raise','supine-breathing') and not ('preparation'=any(purposes));
