import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const isLocal = process.env.SUPABASE_DB_TARGET === "local";
const executable = process.platform === "win32" ? "npx.cmd" : "npx";
// These fixtures exercise RPCs that existed before the catalog cutover. The
// historical CI pass runs them against their actual schema, never against a
// hosted database or via compatibility endpoints in the current application.
const legacyFiles = new Set([
  "assisted_workout_generation_rls.sql",
  "beta_readiness_rls.sql",
  "booked_workout_preparation.sql",
  "coach_quick_start_rls.sql",
  "equipment_pound_units_rls.sql",
  "gate4_intake_prescription_rls.sql",
  "gym_references_rls.sql",
  "intake_injury_spots_rls.sql",
  "starting_loads_rls.sql",
  "workout_now_owner_rls.sql",
  "workout_quality_rls.sql",
]);
const legacy = process.env.RAVOGE_PRE_CATALOG_TESTS === "yes";
if (legacy && !isLocal) throw new Error("Pre-catalog tests require an isolated local database");
const files = readdirSync("supabase/tests")
  .filter((file) => file.endsWith(".sql") && legacyFiles.has(file) === legacy).sort();
const projectId = readFileSync("supabase/config.toml", "utf8").match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];

if (isLocal && !projectId) {
  throw new Error("Supabase project_id is missing from supabase/config.toml.");
}

for (const file of files) {
  const path = join("supabase/tests", file);
  process.stdout.write(`\nDatabase test: ${file}\n`);
  if (isLocal) {
    execFileSync("docker", ["exec", "-i", `supabase_db_${projectId}`, "psql", "--username", "postgres", "--dbname", "postgres", "--set", "ON_ERROR_STOP=on"], {
      input: readFileSync(path),
      stdio: ["pipe", "inherit", "inherit"],
    });
  } else {
    execFileSync(executable, ["--yes", "supabase@2.117.0", "db", "query", "--linked", "--file", path, "--agent", "no"], {
      stdio: "inherit",
    });
  }
}
