import { parse } from "csv-parse/browser/esm";
import { strFromU8, unzipSync } from "fflate";

export type WorkoutImportBlock = { text: string; goal?: string; duration?: string };

const BLOCK_LENGTH = 4_000;
const READ_SIZE = 64 * 1024;
const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function* blocksFromText(text: string, fields?: Pick<WorkoutImportBlock, "goal" | "duration">): Generator<WorkoutImportBlock> {
  let rest = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
  while (rest) {
    let end = Math.min(BLOCK_LENGTH, rest.length);
    if (end < rest.length) {
      const newline = rest.lastIndexOf("\n", end - 1);
      const space = rest.lastIndexOf(" ", end - 1);
      if (newline > end / 2) end = newline;
      else if (space > end / 2) end = space;
      else if (/[\uDC00-\uDFFF]/.test(rest[end])) end--;
    }
    yield { text: rest.slice(0, end).trim(), ...fields };
    rest = rest.slice(end).trimStart();
  }
}

async function* noteBlocks(chunks: AsyncIterable<string>) {
  let partial = "";
  let workout: string[] = [];
  let length = 0;
  const isHeading = /^(?:workout|day|session|week)\s+(?:\d+\b|[a-z]?\s*[:–-])/i;
  function* addLine(value: string) {
    const line = value.trim();
    if ((!line || isHeading.test(line) || length + line.length > BLOCK_LENGTH) && workout.length) {
      yield* blocksFromText(workout.join("\n"));
      workout = [];
      length = 0;
    }
    if (line.length > BLOCK_LENGTH) yield* blocksFromText(line);
    else if (line) {
      workout.push(line);
      length += line.length + 1;
    }
  }
  for await (const chunk of chunks) {
    const lines = (partial + chunk).split(/\r\n|\n|\r(?!$)/);
    partial = lines.pop() ?? "";
    if (partial.length > BLOCK_LENGTH) {
      const lastSpace = partial.lastIndexOf(" ");
      const keepFrom = lastSpace >= partial.length - 100 ? lastSpace : partial.length;
      lines.push(partial.slice(0, keepFrom));
      partial = partial.slice(keepFrom);
    }
    for (const line of lines) yield* addLine(line);
  }
  yield* addLine(partial);
  yield* addLine("");
}

async function* textChunks(file: File) {
  const decoder = new TextDecoder();
  for (let start = 0; start < file.size; start += READ_SIZE) {
    yield decoder.decode(await file.slice(start, start + READ_SIZE).arrayBuffer(), { stream: true });
  }
  yield decoder.decode();
}

async function* wordChunks(file: File) {
  const docSize = 60 * 1024 * 1024;
  if (file.size > docSize) throw new Error("Export this large document from Google Docs as plain text and upload the .txt file.");
  const contents = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: entry => entry.name === "word/document.xml" && entry.originalSize <= docSize,
  });
  if (!contents["word/document.xml"]) throw new Error("This document could not be opened. Export it as .docx or .txt and try again.");
  const document = new DOMParser().parseFromString(strFromU8(contents["word/document.xml"]), "application/xml");
  if (document.querySelector("parsererror")) throw new Error("This Word document could not be read.");
  for (const paragraph of document.getElementsByTagNameNS(WORD_NS, "p")) {
    const text = [...paragraph.getElementsByTagNameNS(WORD_NS, "t")].map(node => node.textContent ?? "").join("");
    yield text + "\n";
  }
}

async function* pdfChunks(file: File) {
  if (file.size > 25 * 1024 * 1024) throw new Error("Split this PDF into files under 25 MB.");
  const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist");
  GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const loading = getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  let foundText = false;
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > 250) throw new Error("Split this PDF into files under 250 pages.");
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index);
      const contents = await page.getTextContent();
      const text = contents.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("");
      foundText ||= !!text.trim();
      yield text + "\n\n";
      page.cleanup();
    }
    if (!foundText) throw new Error("This PDF contains scanned pages. Paste the workout text or upload a PDF with selectable text.");
  } finally {
    await loading.destroy();
  }
}

async function* csvRows(file: File) {
  const parser = parse({ bom: true, relax_column_count: true, relax_quotes: true, max_record_size: 4 * 1024 * 1024 });
  let pending: string[][] = [];
  let parseError: Error | undefined;
  parser.on("data", (row: string[]) => pending.push(row));
  parser.on("error", (error: Error) => { parseError = error; });
  try {
    for await (const chunk of textChunks(file)) {
      await new Promise<void>((resolve, reject) => parser.write(chunk, error => error ? reject(error) : resolve()));
      yield* pending;
      pending = [];
    }
    if (parseError) throw parseError;
    await new Promise<void>((resolve, reject) => {
      parser.once("end", resolve);
      parser.once("error", reject);
      parser.end();
    });
    yield* pending;
  } finally {
    parser.removeAllListeners();
  }
}

async function* csvBlocks(file: File) {
  let headers: string[] | undefined;
  let workoutIndex = -1;
  let goalIndex = -1;
  let durationIndex = -1;
  let exerciseRows = false;
  let workoutName = "";
  let lines: string[] = [];
  let length = 0;
  let fields: Pick<WorkoutImportBlock, "goal" | "duration"> = {};
  for await (const row of csvRows(file)) {
    if (!headers && row.some(cell => cell.trim())) {
      headers = row.map(cell => cell.trim().toLowerCase().replaceAll(/[_-]+/g, " "));
      workoutIndex = headers.findIndex(h => /^(?:workout(?: name| title| id)?|session(?: name| id)?|day)$/.test(h));
      goalIndex = headers.findIndex(h => /^(?:primary )?goal$/.test(h));
      durationIndex = headers.findIndex(h => /^duration(?: minutes| mins)?$/.test(h));
      exerciseRows = headers.some(h => /^(?:exercise(?: name| title)?|movement(?: name)?|sets|reps)$/.test(h));
      if (workoutIndex >= 0 || exerciseRows || goalIndex >= 0 || durationIndex >= 0 ||
        headers.some(h => /^(?:notes|program|exercises|workout notes|workout description)$/.test(h))) continue;
    }
    const text = row.map(cell => cell.trim()).filter(Boolean).join(" · ");
    const name = row[workoutIndex]?.trim() ?? "";
    const goal = row[goalIndex]?.trim().toLowerCase().replaceAll(/[ -]+/g, "_").slice(0, 80);
    const duration = row[durationIndex]?.trim().match(/^\d{1,3}(?=\s|$)/)?.[0];
    if ((!exerciseRows || !text || (name && name !== workoutName) || length + text.length > BLOCK_LENGTH || lines.length >= 16) && lines.length) {
      yield* blocksFromText(lines.join("\n"), fields);
      lines = [];
      length = 0;
      fields = {};
    }
    if (!text) continue;
    workoutName = name || workoutName;
    if (!exerciseRows || text.length > BLOCK_LENGTH) {
      yield* blocksFromText(text, { goal, duration });
    } else {
      lines.push(text);
      length += text.length + 1;
      fields.goal ||= goal;
      fields.duration ||= duration;
    }
  }
  yield* blocksFromText(lines.join("\n"), fields);
}

export function readWorkoutImport(file: File): AsyncIterable<WorkoutImportBlock> {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  if (extension === "csv") return csvBlocks(file);
  if (extension === "pdf") return noteBlocks(pdfChunks(file));
  if (extension === "docx") return noteBlocks(wordChunks(file));
  if (extension === "txt" || extension === "md") return noteBlocks(textChunks(file));
  throw new Error("Choose a .txt, .md, .csv, .docx or .pdf workout file.");
}
