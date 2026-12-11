-- Global catalog entries only. Existing gym uploads and workout history stay intact.
insert into public.exercise_library (
  slug, name, movement_pattern, primary_quality, difficulty, equipment_requirements,
  contraindication_tags, purposes, laterality, measurement, default_rep_min, default_rep_max,
  default_set_min, default_set_max, primary_muscles, coach_cue
) values
  ('wall-ankle-rock', 'Wall Ankle Rock', 'unilateral', 'general_fitness', 'beginner', '{}', '{knee_flexion,balance}', '{mobility,preparation}', 'unilateral', 'reps', 5, 10, 1, 2, '{calves}', 'Use light wall support and keep the heel down through a comfortable range.'),
  ('quadruped-rock-back', 'Quadruped Rock-back', 'hinge', 'general_fitness', 'beginner', '{}', '{hinge,knee_flexion,wrist_load,kneeling}', '{mobility,preparation}', 'bilateral', 'reps', 5, 10, 1, 2, '{glutes}', 'Rock back gently with a controlled trunk and comfortable contact at the hands and knees.'),
  ('seated-hip-rotation', 'Seated Hip Rotation', 'unilateral', 'general_fitness', 'beginner', '{}', '{knee_flexion}', '{mobility,preparation}', 'unilateral', 'reps', 5, 10, 1, 2, '{hip_rotators}', 'Rotate through a comfortable range without forcing the knee or the end position.'),
  ('supine-active-hamstring-reach', 'Supine Active Hamstring Reach', 'hinge', 'general_fitness', 'beginner', '{}', '{hinge,supine}', '{mobility,preparation}', 'unilateral', 'reps', 5, 10, 1, 2, '{hamstrings}', 'Straighten the knee gradually through a comfortable range while keeping the trunk quiet.'),
  ('standing-hip-flexor-rock', 'Standing Hip-flexor Rock', 'unilateral', 'general_fitness', 'beginner', '{}', '{knee_flexion,balance}', '{mobility,preparation}', 'unilateral', 'reps', 5, 10, 1, 2, '{hip_flexors}', 'Use a supported split stance and keep the trunk tall as the hips move gently forward.'),
  ('seated-thoracic-rotation', 'Seated Thoracic Rotation', 'horizontal_pull', 'general_fitness', 'beginner', '{}', '{rotation}', '{mobility,preparation}', 'unilateral', 'reps', 5, 10, 1, 2, '{thoracic_rotators}', 'Rotate comfortably with the hips steady. Keep the shoulders relaxed.'),
  ('side-lying-open-book', 'Side-lying Open Book', 'horizontal_pull', 'general_fitness', 'beginner', '{}', '{rotation,horizontal_push}', '{mobility,preparation}', 'unilateral', 'reps', 5, 10, 1, 2, '{thoracic_rotators}', 'Open the chest through an easy range while keeping the knees supported.'),
  ('wall-hip-hinge', 'Wall Hip Hinge', 'hinge', 'general_fitness', 'beginner', '{}', '{hinge,balance}', '{preparation,technique}', 'bilateral', 'reps', 5, 12, 1, 3, '{glutes,hamstrings}', 'Reach back toward the wall and stand tall without leaning back.'),
  ('wall-push-up', 'Wall Push-up', 'horizontal_push', 'general_fitness', 'beginner', '{}', '{horizontal_push,wrist_load}', '{strength,preparation}', 'bilateral', 'reps', 6, 15, 1, 3, '{chest,triceps}', 'Choose a wall angle that lets you hold a steady trunk and finish each repetition smoothly.'),
  ('prone-w-raise', 'Prone W Raise', 'horizontal_pull', 'general_fitness', 'beginner', '{}', '{rotation}', '{strength,accessory,stability}', 'bilateral', 'reps', 6, 15, 1, 3, '{upper_back,rotator_cuff}', 'Keep the neck relaxed, and lift the elbows slightly with a controlled shoulder-blade motion.'),
  ('side-lying-hip-abduction', 'Side-lying Hip Abduction', 'unilateral', 'general_fitness', 'beginner', '{}', '{}', '{accessory,stability}', 'unilateral', 'reps', 6, 15, 1, 3, '{gluteus_medius}', 'Keep the pelvis stacked and lift only as far as you can control.'),
  ('standing-pallof-press', 'Standing Pallof Press', 'carry', 'general_fitness', 'beginner', '{bands}', '{horizontal_push,rotation,balance}', '{accessory,core,stability}', 'unilateral', 'reps', 6, 12, 1, 3, '{trunk}', 'Use a secure band anchor and resist rotation as you press out.'),
  ('band-external-rotation', 'Band External Rotation', 'horizontal_pull', 'general_fitness', 'beginner', '{bands}', '{rotation}', '{accessory,stability}', 'unilateral', 'reps', 6, 15, 1, 3, '{rotator_cuff}', 'Keep the elbow near your side and use light tension through a controlled range.'),
  ('easy-standing-march', 'Easy Standing March', 'conditioning', 'general_fitness', 'beginner', '{}', '{balance,knee_flexion,conditioning}', '{conditioning,preparation,recovery}', 'alternating', 'time', 1, 1, 1, 3, '{quadriceps,hip_flexors}', 'Use a relaxed pace and stable support if needed.'),
  ('supine-breathing', 'Supine Breathing', 'carry', 'general_fitness', 'beginner', '{}', '{supine}', '{recovery}', 'bilateral', 'time', 1, 1, 1, 2, '{trunk}', 'Find a comfortable position and breathe at a relaxed pace.'),
  ('low-squat-jump', 'Low Squat Jump', 'squat', 'athletic_performance', 'intermediate', '{open_training_area}', '{impact,knee_flexion,balance,axial_load}', '{power}', 'bilateral', 'reps', 3, 5, 1, 3, '{quadriceps,glutes,calves}', 'Use a low jump in clear space. Reset between repetitions and land under control.'),
  ('medicine-ball-scoop-toss', 'Medicine Ball Scoop Toss', 'hinge', 'athletic_performance', 'intermediate', '{medicine_balls,open_training_area}', '{impact,hinge,axial_load,horizontal_push,balance}', '{power}', 'bilateral', 'reps', 3, 5, 1, 3, '{glutes,hamstrings,trunk}', 'Use a suitable ball and designated clear throwing space. Reset before each toss.')
on conflict (slug) where organization_id is null do nothing;

with tags(slug, added) as (values
  ('dead-bug', array['core','stability']), ('bird-dog', array['core','stability']),
  ('front-plank', array['core','stability']), ('side-plank', array['core','stability']),
  ('calf-raise', array['accessory']), ('hamstring-curl', array['accessory']),
  ('dumbbell-curl', array['accessory']), ('cable-triceps-pressdown', array['accessory']),
  ('single-leg-rdl', array['accessory','stability']), ('band-pull-apart', array['accessory','stability']),
  ('medicine-ball-chest-pass', array['power']), ('easy-walk', array['conditioning','recovery']),
  ('turf-walk', array['conditioning','recovery']), ('farmer-carry', array['core']), ('suitcase-carry', array['core'])
)
update public.exercise_library e
set purposes = array(select distinct tag from unnest(e.purposes || tags.added) tag order by tag)
from tags where e.organization_id is null and e.slug = tags.slug and not (tags.added <@ e.purposes);

-- A load-bearing toss requires both a suitable ball and confirmed space.
update public.exercise_library
set equipment_requirements = equipment_requirements || array['open_training_area']
where organization_id is null and slug = 'medicine-ball-chest-pass'
  and not ('open_training_area' = any(equipment_requirements));

insert into public.exercise_load_rules (
  exercise_id, version, prescription_type, weight_semantics, calibration_strategy, explanation
)
select id, 1,
  case when 'bands' = any(equipment_requirements) then 'band'
       when 'medicine_balls' = any(equipment_requirements) then 'weighted'
       when measurement = 'time' then 'time' else 'bodyweight' end,
  case when 'medicine_balls' = any(equipment_requirements) then 'total' else 'none' end,
  case when 'medicine_balls' = any(equipment_requirements) then 'coach_required' else 'lightest_confirmed' end,
  'Coach reviews the movement and setup. No load is inferred from unrelated exercise performance.'
from public.exercise_library
where organization_id is null and slug in (
  'wall-ankle-rock','quadruped-rock-back','seated-hip-rotation','supine-active-hamstring-reach',
  'standing-hip-flexor-rock','seated-thoracic-rotation','side-lying-open-book','wall-hip-hinge','wall-push-up','prone-w-raise',
  'side-lying-hip-abduction','standing-pallof-press','band-external-rotation','easy-standing-march','supine-breathing',
  'low-squat-jump','medicine-ball-scoop-toss'
)
on conflict (exercise_id, version) where organization_id is null do nothing;
