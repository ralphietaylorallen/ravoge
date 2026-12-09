"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import styles from "./dashboard.module.css";
import { readWorkoutImport, type WorkoutImportBlock } from "@/lib/coach-workout-import";

async function sendBatch(id: string, filename: string, offset: number, blocks: WorkoutImportBlock[], finish: boolean) {
  const body = JSON.stringify({ id, filename, offset, blocks, finish });
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch("/api/coach/workout-library", {
      method: "POST", headers: { "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (response?.ok) return;
    if (response && response.status < 500) {
      const result = await response.json().catch(() => null);
      throw new Error(result?.error ?? "The upload could not be saved.");
    }
  }
  throw new Error("The connection interrupted this upload. Select the file again to resume.");
}

export function CoachWorkoutUpload() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const previousAttempts = useRef(new Map<string, string>());
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState("");
  const [failures, setFailures] = useState<string[]>([]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !input.current?.files?.length) return;
    const files = [...input.current.files];
    const failed: string[] = [];
    let active = 0;
    setPending(true);
    setFailures([]);
    for (const file of files) {
      const key = JSON.stringify([file.name, file.size, file.lastModified]);
      const id = previousAttempts.current.get(key) ?? crypto.randomUUID();
      const filename = Array.from(file.name).slice(0, 120).join("");
      previousAttempts.current.set(key, id);
      let batch: WorkoutImportBlock[] = [];
      let offset = 0;
      setProgress(`Reading ${filename}…`);
      try {
        for await (const block of readWorkoutImport(file)) {
          batch.push(block);
          if (batch.length < 16) continue;
          await sendBatch(id, filename, offset, batch, false);
          offset += batch.length;
          batch = [];
          setProgress(`Uploading ${filename} · ${offset} blocks received`);
        }
        if (!offset && !batch.length) throw new Error("No workout text was found in this file.");
        await sendBatch(id, filename, offset, batch, true);
        previousAttempts.current.delete(key);
        active++;
      } catch (error) {
        failed.push(`${filename} — ${error instanceof Error ? error.message : "The file could not be uploaded."}`);
      }
    }
    if (input.current) input.current.value = "";
    setFailures(failed);
    setProgress(active ? `${active} ${active === 1 ? "file is" : "files are"} active in your workout library.` : "");
    setPending(false);
    if (active) router.refresh();
  }

  return (
    <form onSubmit={upload} className={styles.panel} aria-busy={pending}>
      <h3>Upload workouts</h3>
      <p>Choose notes, CSV or Word files. In Google Docs, use File → Download → Microsoft Word (.docx) or Plain Text (.txt).</p>
      <p>Use workout templates without client names, contact details or health information.</p>
      <label className={styles.field}>Workout files
        <input ref={input} type="file" accept=".txt,.md,.csv,.docx" multiple required disabled={pending} />
      </label>
      <button className={styles.action} type="submit" disabled={pending}>{pending ? "Uploading…" : "Upload workouts"}</button>
      <p role="status">{progress}</p>
      {failures.length > 0 && <ul role="alert">{failures.map((failure, index) => <li key={index}>{failure}</li>)}</ul>}
    </form>
  );
}
