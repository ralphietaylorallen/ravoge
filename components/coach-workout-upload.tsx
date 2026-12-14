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
  const notes = useRef<HTMLTextAreaElement>(null);
  const previousAttempts = useRef(new Map<string, string>());
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState("");
  const [failures, setFailures] = useState<string[]>([]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const text = notes.current?.value.trim();
    const files = Array.from(input.current?.files ?? []);
    if (!text && !files.length) {
      setFailures(["Paste a workout or choose a file."]);
      return;
    }
    if (text) files.unshift(new File([text], "Pasted workout examples.txt", { type: "text/plain" }));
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
    if (notes.current && !failed.some(item => item.startsWith("Pasted workout examples.txt —"))) notes.current.value = "";
    setFailures(failed);
    setProgress(active ? `${active} ${active === 1 ? "file is" : "files are"} active in your workout library.` : "");
    setPending(false);
    if (active) router.refresh();
  }

  return (
    <form onSubmit={upload} className={styles.panel} aria-busy={pending}>
      <h3>Add your personal style</h3>
      <p>Paste past workouts or add PDF, Word, CSV, or text files.</p>
      <p>Use workout templates without client names, contact details or health information.</p>
      <label className={styles.field}>Paste workouts
        <textarea ref={notes} maxLength={100000} rows={5} disabled={pending} placeholder="Day 1: Kettlebell swings, goblet squats, rower intervals…" />
      </label>
      <label className={styles.field}>Workout files
        <input ref={input} type="file" accept=".txt,.md,.csv,.docx,.pdf" multiple disabled={pending} />
      </label>
      <button className={styles.action} type="submit" disabled={pending}>{pending ? "Saving…" : "Save workout examples"}</button>
      <p role="status">{progress}</p>
      {failures.length > 0 && <ul role="alert">{failures.map((failure, index) => <li key={index}>{failure}</li>)}</ul>}
    </form>
  );
}
