import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import styles from "./marketing-home.module.css";

export const metadata: Metadata = {
  title: "Ravoge | Training software for gyms and coaches",
  description: "Training software built for gym owners and coaches. Personalized programming, real-time reporting, and continuity across coaches.",
};

const artwork = "/images/ravoge-home-desktop.webp";
const email = "hello@ravoge.com";
const demo = `mailto:${email}?subject=Ravoge%20demo%20request`;

const benefits = [
  ["Program smarter.", "Personalized programming built around your equipment."],
  ["Make progress visible.", "Real-time reporting for clients, coaches and owners."],
  ["Retain clients longer.", "Better results. Greater lifetime value."],
  ["Build consistency.", "Coaches change. Client progress continues."],
] as const;

export default function Home() {
  return (
    <main className={styles.page}>
      <section className={styles.cover} aria-labelledby="ravoge-headline">
        <Image src={artwork} alt="" width={1672} height={941} unoptimized preload
          className={styles.desktopArt} />

        <header className={styles.header}>
          <Link href="/" aria-label="Ravoge home" className={styles.mobileBrand}>
            <Image src={artwork} alt="" width={1672} height={941} unoptimized />
          </Link>
          <nav className={styles.nav} aria-label="Main navigation">
            <Link className={styles.home} href="/" aria-current="page"><span>Home</span></Link>
            <a className={styles.about} href="#about"><span>About Us</span></a>
            <a className={styles.featuresLink} href="#features"><span>Features</span></a>
            <a className={styles.contact} href="#contact"><span>Contact</span></a>
            <a className={styles.navDemo} href={demo}><span>Request a Demo</span></a>
            <Link className={styles.login} href="/login" prefetch={false}>Log in</Link>
          </nav>
        </header>

        <div className={styles.intro}>
          <h1 id="ravoge-headline">
            <span>Better training.</span>
            <span>Stronger retention.</span>
            <span>A more profitable gym.</span>
          </h1>
          <p>Training software built for gym owners and coaches.</p>
        </div>
        <a className={styles.heroDemo} href={demo}><span>Request a Demo <span aria-hidden="true">→</span></span></a>

        <div className={styles.mobileProduct} aria-hidden="true">
          <Image src={artwork} alt="" width={1672} height={941} unoptimized />
        </div>
        <section className={styles.features} id="features" aria-label="Features">
          <ul>
            {benefits.map(([title, message]) => (
              <li key={title}><h2>{title}</h2><p>{message}</p></li>
            ))}
          </ul>
        </section>
        <p className={styles.invitation}>See what Ravoge can do for your gym.</p>
      </section>

      <div className={styles.info}>
        <section id="about" aria-labelledby="ravoge-about">
          <h2 id="ravoge-about">About Us</h2>
          <p>Ravoge brings training programs, client progress, and coach handoffs together for independent gyms.</p>
        </section>
        <section id="contact" aria-labelledby="ravoge-contact">
          <h2 id="ravoge-contact">Contact</h2>
          <a href={`mailto:${email}`}>{email}</a>
        </section>
      </div>
      <footer className={styles.footer}>
        <Link href="/login" prefetch={false}>Log in to Ravoge</Link>
        <Link href="/legal/client-privacy" prefetch={false}>Privacy Notice</Link>
      </footer>
    </main>
  );
}
