import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { featureRoles, findFeatureRole, roles } from "../roles";
import styles from "../features.module.css";

type Props = { params: Promise<{ role: string }> };

export function generateStaticParams() {
  return featureRoles.map(role => ({ role }));
}

export const dynamicParams = false;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const role = findFeatureRole((await params).role);
  if (!role) notFound();
  const feature = roles[role];
  return { title: `${feature.label} Features | Ravoge`, description: feature.overview };
}

const sessionValues = [
  { label: "Week 1", dollars: 2800 },
  { label: "Week 2", dollars: 3150 },
  { label: "Week 3", dollars: 3360 },
  { label: "Week 4", dollars: 3920 },
];

export default async function FeatureDetails({ params }: Props) {
  const role = findFeatureRole((await params).role);
  if (!role) notFound();
  const feature = roles[role];
  const image = `/images/features/${role}-dashboard.webp`;

  return <main className={styles.container}>
    <Link className={styles.back} href="/features">← All features</Link>
    <header className={styles.detailHeading}>
      <h1>{feature.label}</h1>
      <p>{feature.hook}</p>
    </header>
    <div className={styles.detailGrid}>
      <figure className={styles.screenFigure}>
        <a className={styles.screen} href={image} aria-label={`Open full-size ${feature.screen} screenshot`}>
          <Image src={image} alt={feature.alt} width={1280} height={850} sizes="(max-width: 840px) 92vw, 70vw" loading="eager" />
        </a>
        <figcaption>{feature.screen} · Demo data</figcaption>
      </figure>
      <div className={styles.overview}>
        <p>{feature.overview}</p>
        <ul>{feature.details.map(detail => <li key={detail}>{detail}</li>)}</ul>
        {role === "owner" && <figure className={styles.chart}>
          <figcaption>
            <strong>Booked session value</strong>
            <span>Illustrative weekly totals</span>
          </figcaption>
          <ul aria-label="Four weeks of sample booked session values">
            {sessionValues.map(({ label, dollars }) => <li key={label}>
              <span className={styles.chartValue}>${dollars.toLocaleString("en-US")}</span>
              <span className={styles.barTrack} aria-hidden="true"><span style={{ height: `${dollars / 40}%` }} /></span>
              <span className={styles.chartLabel}>{label}</span>
            </li>)}
          </ul>
        </figure>}
      </div>
    </div>
    <nav className={styles.roleNav} aria-label="Other feature pages">
      {featureRoles.filter(next => next !== role).map(next =>
        <Link key={next} href={`/features/${next}`}>{roles[next].label} features <span aria-hidden="true">→</span></Link>
      )}
    </nav>
  </main>;
}
