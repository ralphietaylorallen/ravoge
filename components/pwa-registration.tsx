"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

export function PwaRegistration() {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if ("serviceWorker" in navigator && window.isSecureContext) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // Installation is optional; authentication and web access continue normally.
      });
    }
  }, []);
  useEffect(() => {
    if (pathname !== "/client" && !pathname?.startsWith("/client/")) return;
    if (pathname === "/client/install") return;
    function refreshOnResume() {
      if (document.visibilityState === "visible") router.refresh();
    }
    function refreshOnRestore(event: PageTransitionEvent) {
      if (event.persisted) refreshOnResume();
    }
    document.addEventListener("visibilitychange", refreshOnResume);
    window.addEventListener("pageshow", refreshOnRestore);
    return () => {
      document.removeEventListener("visibilitychange", refreshOnResume);
      window.removeEventListener("pageshow", refreshOnRestore);
    };
  }, [pathname, router]);
  return null;
}
