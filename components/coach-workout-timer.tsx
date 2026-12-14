"use client";

import { useEffect, useState } from "react";
import styles from "./workout-player.module.css";

const stopped = { elapsedMs: 0, startedAt: null as number | null, checkedAt: 0 };

export function CoachWorkoutTimer() {
  const [mode, setMode] = useState<"up" | "down">("up");
  const [minutes, setMinutes] = useState("0");
  const [seconds, setSeconds] = useState("30");
  const [clock, setClock] = useState(stopped);
  const countdownMs = (Number(minutes) * 60 + Number(seconds)) * 1000;
  const limit = mode === "down" ? countdownMs : Infinity;
  const running = clock.startedAt !== null;
  const elapsedMs = clock.elapsedMs + (clock.startedAt === null ? 0 : clock.checkedAt - clock.startedAt);
  const done = countdownMs > 0 && elapsedMs >= limit;
  const displaySeconds = mode === "down"
    ? Math.max(0, Math.ceil((countdownMs - elapsedMs) / 1000))
    : Math.floor(elapsedMs / 1000);

  useEffect(() => {
    if (!running) return;
    const tick = () => {
      const now = Date.now();
      setClock(current => {
        if (current.startedAt === null) return current;
        if (current.elapsedMs + now - current.startedAt >= limit) {
          return { ...stopped, elapsedMs: limit };
        }
        return { ...current, checkedAt: now };
      });
    };
    const interval = window.setInterval(tick, 200);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [limit, running]);

  function toggleClock() {
    const now = Date.now();
    setClock(current => current.startedAt === null
      ? { elapsedMs: current.elapsedMs >= limit ? 0 : current.elapsedMs, startedAt: now, checkedAt: now }
      : { ...stopped, elapsedMs: Math.min(limit, current.elapsedMs + now - current.startedAt) });
  }

  return <details className={styles.coachTimer}>
    <summary>
      <strong>Timer</strong>
      <span role="timer" aria-label={mode === "up" ? "Stopwatch" : "Countdown"}>
        {Math.floor(displaySeconds / 60)}:{String(displaySeconds % 60).padStart(2, "0")}
      </span>
      <span role="status">{done ? "Time’s up" : ""}</span>
      <span className={styles.chevron} aria-hidden="true">⌄</span>
    </summary>
    <form onSubmit={event => { event.preventDefault(); toggleClock(); }}>
      <div className={styles.actions} role="group" aria-label="Timer mode">
        <button type="button" aria-pressed={mode === "up"} disabled={running}
          onClick={() => { setMode("up"); setClock(stopped); }}>Count up</button>
        <button type="button" aria-pressed={mode === "down"} disabled={running}
          onClick={() => { setMode("down"); setClock(stopped); }}>Count down</button>
      </div>
      {mode === "down" && <div className={styles.timerSetup}>
        <label>Minutes<input name="minutes" type="number" inputMode="numeric" min={0} max={99}
          value={minutes} disabled={running} onChange={event => { setMinutes(event.target.value); setClock(stopped); }}/></label>
        <label>Seconds<input name="seconds" type="number" inputMode="numeric" min={0} max={59}
          value={seconds} disabled={running} onChange={event => { setSeconds(event.target.value); setClock(stopped); }}/></label>
        <div className={styles.actions} aria-label="Countdown presets" role="group">
          {[30, 60].map(preset => <button key={preset} type="button" disabled={running}
            onClick={() => { setMinutes(String(Math.floor(preset / 60))); setSeconds(String(preset % 60)); setClock(stopped); }}>
            {preset === 30 ? "30 sec" : "1 min"}
          </button>)}
        </div>
      </div>}
      <div className={styles.actions}>
        <button className={styles.primary} type="submit" disabled={mode === "down" && !(countdownMs > 0)}>
          {running ? "Pause" : elapsedMs > 0 && !done ? "Resume" : "Start"}
        </button>
        <button type="button" disabled={!running && elapsedMs === 0} onClick={() => setClock(stopped)}>Reset</button>
      </div>
    </form>
  </details>;
}
