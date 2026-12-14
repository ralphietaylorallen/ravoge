import Image from "next/image";
import Link from "next/link";
import { ContactLink } from "./contact-link";
import styles from "./marketing-home.module.css";

export const contactEmail = "hello@ravoge.com";
export const demoLink = `mailto:${contactEmail}?subject=Ravoge%20demo%20request`;

type MarketingPage = "home" | "about" | "features";

export function MarketingNav({ page = "home" }: { page?: MarketingPage }) {
  return <nav className={styles.nav} aria-label="Main navigation">
    <Link className={styles.home} href="/" aria-current={page === "home" ? "page" : undefined}><span>Home</span></Link>
    <Link className={styles.about} href="/about" aria-current={page === "about" ? "page" : undefined}><span>About Us</span></Link>
    <Link className={styles.featuresLink} href="/features" aria-current={page === "features" ? "page" : undefined}><span>Features</span></Link>
    <ContactLink className={styles.contact} />
    <a className={styles.navDemo} href={demoLink}><span>Request a Demo</span></a>
    <Link className={styles.login} href="/login" prefetch={false}>Log in</Link>
  </nav>;
}

export function MarketingHeader({ page }: { page: Exclude<MarketingPage, "home"> }) {
  return <header className={styles.aboutHeader}>
    <Link className={styles.aboutBrand} href="/" aria-label="Ravoge home">
      <Image src="/brand/ravoge-wolf-transparent.png" alt="" width={44} height={50} />
      <span>Ravoge</span>
    </Link>
    <MarketingNav page={page} />
  </header>;
}

export function MarketingFooter() {
  return <footer className={styles.footer} id="contact">
    <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
    <Link href="/login" prefetch={false}>Log in to Ravoge</Link>
    <Link href="/legal/client-privacy" prefetch={false}>Privacy Notice</Link>
  </footer>;
}
