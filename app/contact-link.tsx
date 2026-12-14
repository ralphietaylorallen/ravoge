"use client";

import { useRef, useState, type FormEvent, type MouseEvent } from "react";
import styles from "./marketing-home.module.css";

export function ContactLink({ className }: { className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const pending = useRef(false);
  const retry = useRef<{ body: string; id: string } | null>(null);
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !dialog.current?.showModal) return;
    event.preventDefault();
    dialog.current.showModal();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const fields = { email: data.get("email"), question: data.get("question"), website: data.get("website") };
    const body = JSON.stringify(fields);
    const id = retry.current?.body === body ? retry.current.id : crypto.randomUUID();
    retry.current = { body, id };
    pending.current = true;
    setStatus("sending");
    setError("");

    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, submission: id }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.sent !== true) {
        setError(response.status === 429 ? "Please wait a minute before sending another message." :
          (result?.error || "We couldn’t send your message. Please try again."));
        setStatus("idle");
        return;
      }

      form.reset();
      retry.current = null;
      setStatus("sent");
    } catch {
      setError("We couldn’t send your message. Please try again.");
      setStatus("idle");
    } finally {
      pending.current = false;
    }
  }

  return <>
    <a href="#contact" className={className} ref={trigger} aria-haspopup="dialog" onClick={open}><span>Contact</span></a>
    <dialog className={styles.contactDialog} ref={dialog} aria-labelledby="contact-title" onClose={() => {
      if (status === "sent") setStatus("idle");
      trigger.current?.focus();
    }}>
      <div className={styles.contactHeading}>
        <h2 id="contact-title">Contact Ravoge</h2>
        <button type="button" aria-label="Close contact form" onClick={() => dialog.current?.close()}>×</button>
      </div>
      {status === "sent" ? <p role="status">Message sent. Thanks for reaching out.</p> :
        <form onSubmit={submit} aria-busy={status === "sending"}>
          <label htmlFor="contact-email">Your email</label>
          <input id="contact-email" name="email" type="email" autoComplete="email" maxLength={320} required />
          <label htmlFor="contact-question">Your question</label>
          <textarea id="contact-question" name="question" rows={5} maxLength={2000} required />
          <input name="website" type="hidden" defaultValue="" />
          {error && <p role="alert">{error} <a href="mailto:hello@ravoge.com">Email us</a></p>}
          <button type="submit" className={styles.contactSend} disabled={status === "sending"}>
            {status === "sending" ? "Sending…" : "Send message"}
          </button>
        </form>}
    </dialog>
  </>;
}
