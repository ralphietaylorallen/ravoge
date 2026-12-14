import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { MarketingFooter, MarketingNav } from "../marketing-nav";
import styles from "../marketing-home.module.css";

export const metadata: Metadata = {
  title: "About Us | Ravoge",
  description: "Meet Ravoge co-founders Dane Fletcher and Ralphie.",
};

const founders = [
  {
    name: "Dane Fletcher",
    photo: styles.dane,
    bio: "Dane is an entrepreneur, coach, and owner of The Pitt Training Facility in Bozeman, MT. With years of experience building high-performance training systems and leading people, Dane brings a hands-on, operator’s perspective to Ravoge, focused on real results, scalability, and business growth.",
  },
  {
    name: "Ralphie",
    photo: styles.ralphie,
    bio: "Ralphie is a product and technology leader with a passion for building simple, powerful solutions that solve real problems. His experience in software, product development, and business operations helps drive Ravoge’s vision of a modern, all-in-one platform for fitness and performance businesses.",
  },
];

export default function About() {
  return <main className={`${styles.page} ${styles.aboutPage}`}>
    <header className={styles.aboutHeader}>
      <Link className={styles.aboutBrand} href="/" aria-label="Ravoge home">
        <Image src="/brand/ravoge-wolf-transparent.png" alt="" width={44} height={50} />
        <span>Ravoge</span>
      </Link>
      <MarketingNav about />
    </header>
    <section className={styles.foundersHero} aria-labelledby="founders-title">
      <div className={styles.mountains} aria-hidden="true">
        <Image src="/images/ravoge-about-desktop.webp" alt="" width={782} height={910} unoptimized />
      </div>
      <p className={styles.eyebrow}>About Us</p>
      <h1 id="founders-title">The Founders</h1>
      <p>Two operators, coaches, and builders with a shared mission to create better tools for the fitness industry.</p>
    </section>
    <div className={styles.founders}>
      {founders.map(({ name, photo, bio }) => <article key={name}>
        <div className={`${styles.founderPhoto} ${photo}`}>
          <Image src="/images/ravoge-about-mobile.webp" alt={name} width={480} height={1760} unoptimized />
        </div>
        <div className={styles.founderBio}>
          <h2>{name}</h2>
          <p className={styles.eyebrow}>Co-founder</p>
          <p>{bio}</p>
        </div>
      </article>)}
    </div>
    <MarketingFooter />
  </main>;
}
