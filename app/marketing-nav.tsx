import Link from "next/link";
import { ContactLink } from "./contact-link";
import styles from "./marketing-home.module.css";

export const contactEmail = "hello@ravoge.com";
export const demoLink = `mailto:${contactEmail}?subject=Ravoge%20demo%20request`;

export function MarketingNav({ about = false }: { about?: boolean }) {
  return <nav className={styles.nav} aria-label="Main navigation">
    <Link className={styles.home} href="/" aria-current={about ? undefined : "page"}><span>Home</span></Link>
    <Link className={styles.about} href="/about" aria-current={about ? "page" : undefined}><span>About Us</span></Link>
    <Link className={styles.featuresLink} href={about ? "/#features" : "#features"}><span>Features</span></Link>
    <ContactLink className={styles.contact} />
    <a className={styles.navDemo} href={demoLink}><span>Request a Demo</span></a>
    <Link className={styles.login} href="/login" prefetch={false}>Log in</Link>
  </nav>;
}

export function MarketingFooter() {
  return <footer className={styles.footer} id="contact">
    <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
    <Link href="/login" prefetch={false}>Log in to Ravoge</Link>
    <Link href="/legal/client-privacy" prefetch={false}>Privacy Notice</Link>
  </footer>;
}
