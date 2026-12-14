import type { Metadata } from "next";
import Image from "next/image";
import { demoLink, MarketingFooter, MarketingNav } from "./marketing-nav";
import styles from "./marketing-home.module.css";

export const metadata: Metadata = {
  title: "Ravoge | Training software for gyms and coaches",
  description: "Training software built for gym owners and coaches. Personalized programming, real-time reporting, and continuity across coaches.",
};

const artwork = "/images/ravoge-home-desktop.webp";
const mobileArtwork = "/images/ravoge-home-mobile.webp";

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
          <MarketingNav />
        </header>

        <div className={styles.mobileBrand} aria-hidden="true">
          <Image src={mobileArtwork} alt="" width={480} height={1446} unoptimized />
        </div>
        <div className={styles.intro}>
          <h1 id="ravoge-headline">
            <span>Better training.</span>
            <span>Stronger retention.</span>
            <span>A more profitable gym.</span>
          </h1>
          <p>Training software built for gym owners and coaches.</p>
        </div>

        <div className={styles.mobileProduct} aria-hidden="true">
          <Image src={mobileArtwork} alt="" width={480} height={1446} unoptimized />
        </div>
        <section className={styles.features} id="features" aria-label="Features">
          <ul>
            {benefits.map(([title, message]) => (
              <li key={title}><h2>{title}</h2><p>{message}</p></li>
            ))}
          </ul>
        </section>
        <p className={styles.invitation}>See what Ravoge can do for your gym.</p>
        <a className={styles.heroDemo} href={demoLink}><span>Request a Demo</span></a>
      </section>
      <MarketingFooter />
    </main>
  );
}
