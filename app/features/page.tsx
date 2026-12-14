import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { featureRoles, roles } from "./roles";
import styles from "./features.module.css";

export const metadata: Metadata = {
  title: "Features | Ravoge",
  description: "Explore the Ravoge workspace for gym owners, coaches, and clients.",
};

export default function Features() {
  return <main className={styles.container}>
    <header className={styles.intro}>
      <h1>Features</h1>
      <p>Explore Ravoge as an owner, coach, or client.</p>
    </header>
    <ul className={styles.board}>
      {featureRoles.map(role => {
        const feature = roles[role];
        return <li key={role}>
          <Link className={styles.tile} href={`/features/${role}`} aria-labelledby={`role-${role}`} aria-describedby={`hook-${role}`}>
            <div className={styles.thumbnail}>
              <Image src={`/images/features/${role}-dashboard.webp`} alt="" width={1280} height={850} sizes="(max-width: 650px) 90vw, (max-width: 950px) 45vw, 32vw" />
            </div>
            <div className={styles.tileInfo}>
              <div>
                <h2 id={`role-${role}`}>{feature.label}</h2>
                <p id={`hook-${role}`}>{feature.hook}</p>
              </div>
              <span aria-hidden="true" className={styles.arrow}>→</span>
            </div>
          </Link>
        </li>;
      })}
    </ul>
    <p className={styles.demoNote}>Example screens use demo data.</p>
  </main>;
}
