import Link from "next/link";

import { CLIENT_AGREEMENTS_VERSION, CLIENT_PRIVACY_UPDATED_ON } from "@/lib/client-agreements";

import styles from "./auth-entry.module.css";

export function ClientWaiverText() {
  return <>
    <p>Using Ravoge can involve strength training, aerobic exercise, equipment, and independent workouts. Known risks include falls, equipment contact, overexertion, muscle strains, joint injuries, aggravation of existing conditions, serious injury, and death.</p>
    <p>I choose to participate voluntarily and assume the inherent risks of the activities I undertake. I will follow my coach’s and gym’s safety instructions, use equipment as directed, and stop if I experience pain, dizziness, or another concerning symptom. Workout suggestions support fitness programming. For medical advice or individual supervision, consult a qualified professional.</p>
    <p>To the extent permitted by applicable law, I release Ravoge from claims arising solely from the inherent risks of my voluntary participation. This agreement preserves claims and rights that applicable law does not allow me to waive, including claims for gross negligence or intentional misconduct.</p>
    <p><strong>By signing this document you may be waiving your legal right to a jury trial to hold the provider legally responsible for any injuries or damages resulting from risks inherent in the sport or recreational opportunity or for any injuries or damages you may suffer due to the provider’s ordinary negligence that are the result of the provider’s failure to exercise reasonable care.</strong></p>
    <p>Checking the waiver box is my electronic signature. I can keep a copy using my browser’s print or save feature. My gym may have its own participation agreement.</p>
  </>;
}

export function ClientPrivacyText() {
  return <>
    <p>Last updated <time dateTime={CLIENT_PRIVACY_UPDATED_ON}>December 8, 2026</time></p>
    <h2>What Ravoge collects</h2>
    <p>Account and contact information, profile information and photos you provide, gym membership and bookings, and your agreement records. Depending on what you or your gym enter, training information can include goals, workout results, fitness assessments, body measurements and InBody results, injury and movement restrictions, and readiness, sleep, nutrition totals, activity, or recovery entries.</p>
    <h2>Who can access it</h2>
    <p>You can access your client records through your account. Your assigned coach and authorized gym administrators can access client information within their roles for training, scheduling, and gym operations. Authorized Ravoge personnel may access information to operate, secure, troubleshoot, or support the service. Access to client records in Ravoge is limited to authorized accounts.</p>
    <h2>What goes to service providers</h2>
    <p>Supabase and Netlify support account authentication, data storage, hosting, and delivery of the application. Email providers such as Resend receive information needed to deliver messages. When assisted workout generation is used, OpenAI receives selected training context such as age, goals, measurements, exercise history, restrictions, recent sleep, nutrition totals, activity and recovery entries, and relevant notes. The workout-generation request is designed to omit direct account identifiers like your name and email. OpenAI still receives some information about your fitness and health.</p>
    <p>Ravoge may disclose information when legally required or to address security, fraud, or safety incidents. Your gym may handle information it accesses under its own privacy practices.</p>
    <h2>Questions and requests</h2>
    <p>Contact <a href="mailto:hello@ravoge.com">hello@ravoge.com</a> with questions or to request access, correction, deletion, a portable copy of the personal data you provided, or withdrawal of consent. Some records may need to be retained for legal, security, or operational reasons.</p>
    <p>If Ravoge declines your privacy request, you can appeal by emailing <a href="mailto:hello@ravoge.com?subject=Privacy%20request%20appeal">hello@ravoge.com</a> and identifying the request you want reviewed.</p>
  </>;
}

export function ClientAgreementFields({ showWaiver = false }: { showWaiver?: boolean }) {
  return (
    <fieldset className={styles.agreementFields}>
      <legend>Review and agree</legend>
      <input type="hidden" name="clientAgreementsVersion" value={CLIENT_AGREEMENTS_VERSION} />
      <details open={showWaiver || undefined}>
        <summary>Workout Waiver and Release of Liability</summary>
        <div><ClientWaiverText /><Link href="/legal/client-waiver" target="_blank" rel="noopener noreferrer">Open a printable copy</Link></div>
      </details>
      <label className={styles.agreementCheck}>
        <input name="acceptClientWaiver" type="checkbox" value="yes" required />
        <span>I have read and electronically sign the Workout Waiver and Release of Liability.</span>
      </label>
      <details>
        <summary>Client Privacy Notice</summary>
        <div><ClientPrivacyText /><Link href="/legal/client-privacy" target="_blank" rel="noopener noreferrer">Open a printable copy</Link></div>
      </details>
      <label className={styles.agreementCheck}>
        <input name="acceptClientPrivacy" type="checkbox" value="yes" required />
        <span>I have read the Client Privacy Notice and agree to the use and sharing of my fitness and health information as described for providing Ravoge’s services.</span>
      </label>
    </fieldset>
  );
}
