import { useId } from "react";
import styles from "./workout-equipment-summary.module.css";

function equipmentLabel(requirement: string) {
  if (requirement === "bands") return "Resistance bands";
  const words = requirement.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function WorkoutEquipmentSummary({
  requirements,
}: {
  requirements: readonly (readonly string[] | null | undefined)[];
}) {
  const headingId = useId();
  const equipment = [...new Set(requirements.flatMap(items => (items ?? [])
    .map(item => item.trim().toLowerCase())
    .filter(item => item && item !== "bodyweight")))];
  const incomplete = !requirements.length || requirements.some(items => items == null);

  return (
    <section className={styles.summary} aria-labelledby={headingId}>
      <h3 id={headingId}>Equipment needed</h3>
      {equipment.length > 0 && (
        <ul>
          {equipment.map(item => <li key={item}>{equipmentLabel(item)}</li>)}
        </ul>
      )}
      {incomplete ? <p>Check any exercises without equipment details.</p>
        : equipment.length === 0 && <p>No equipment needed.</p>}
    </section>
  );
}
