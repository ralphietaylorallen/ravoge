"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { getLoginErrorMessage, PASSWORD_LOGIN_PATH } from "@/lib/login-form";

import styles from "./auth-entry.module.css";

export function LoginForm({
  clientSignupHref,
  invitationEmail,
  invitationToken,
  initialError,
}: {
  clientSignupHref?: string;
  invitationEmail?: string;
  invitationToken?: string;
  initialError?: string;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState(initialError);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const form = event.currentTarget;
    setPending(true);
    setMessage(undefined);
    try {
      const response = await fetch(form.action, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new FormData(form),
      });
      const result: { destination?: string; error?: string } = await response.json();
      if (response.ok && result.destination) {
        window.location.assign(result.destination);
        return;
      }
      setMessage(getLoginErrorMessage(result.error) ?? getLoginErrorMessage("unavailable"));
    } catch {
      setMessage(getLoginErrorMessage("unavailable"));
    }
    setPending(false);
  }

  return (
    <form action={PASSWORD_LOGIN_PATH} method="post" onSubmit={submit} className={styles.form}>
      {invitationToken ? <input name="invitationToken" type="hidden" value={invitationToken} /> : null}
      <div className={styles.field}>
        <label htmlFor="email">Email</label>
        <input
          autoComplete="email"
          defaultValue={invitationEmail ?? ""}
          id="email"
          name="email"
          readOnly={Boolean(invitationEmail)}
          required
          type="email"
        />
      </div>

      <div className={styles.field}>
        <label htmlFor="password">Password</label>
        <input
          autoComplete="current-password"
          id="password"
          name="password"
          required
          type="password"
        />
      </div>

      <button className={styles.primaryAction} disabled={pending} type="submit">
        {pending ? "Signing in…" : "Login"}
        <span aria-hidden="true">→</span>
      </button>

      {message && (
        <p className={`${styles.formNotice} ${styles.formError}`} role="alert">
          {message}
        </p>
      )}

      <div className={styles.formLinks}>
        <Link href="/reset-password">Forgot password?</Link>
        <Link href={clientSignupHref ?? "/signup"}>
          Don’t have an account? <strong>Sign up</strong>
        </Link>
      </div>
    </form>
  );
}
