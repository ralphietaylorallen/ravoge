import { MarketingFooter, MarketingHeader } from "../marketing-nav";
import marketing from "../marketing-home.module.css";

export default function FeaturesLayout({ children }: { children: React.ReactNode }) {
  return <div className={marketing.page}>
    <MarketingHeader page="features" />
    {children}
    <MarketingFooter />
  </div>;
}
