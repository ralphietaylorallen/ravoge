-- Match the manual and structured workout inputs, where zero means no rest.
set local lock_timeout = '3s';
alter table public.workout_exercises
  drop constraint workout_exercises_rest_seconds_check,
  add constraint workout_exercises_rest_seconds_check
    check (rest_seconds between 0 and 1800);
