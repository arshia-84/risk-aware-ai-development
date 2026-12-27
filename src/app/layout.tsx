import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { AccountHeader } from "@/components/auth/AccountHeader";
import { PageTransition } from "@/components/ui/PageTransition";
import { AuthProvider } from "@/components/auth/AuthProvider";
import { GuideTour } from "@/components/guide/GuideTour";
import { getAppUrl } from "@lib/config/appUrl";

export const metadata: Metadata = {
  title: "Risk-Aware AI Development",
  description: "Let AI Build. Let Risk Decide.",
  // Absolute URLs in metadata (OpenGraph/canonical) resolve against the
  // configured public origin (NEXT_PUBLIC_APP_URL, see lib/config/appUrl).
  metadataBase: new URL(getAppUrl()),
};

// Phase 6: the Auth.js SessionProvider wraps the app so client components can read
// the signed-in user (AccountHeader). Session checks that gate routes happen in
// src/middleware.ts and on the server in each protected page. Phase P3 adds the
// aurora background layer and Framer Motion page transitions.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="text-slate-100 antialiased">
        <div className="aurora" aria-hidden="true" />
        <AuthProvider>
          <AccountHeader />
          <PageTransition>{children}</PageTransition>
          <GuideTour />
        </AuthProvider>
      </body>
    </html>
  );
}
