import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { AccountHeader } from "@/components/auth/AccountHeader";
import { AuthProvider } from "@/components/auth/AuthProvider";

export const metadata: Metadata = {
  title: "Risk-Aware AI Development",
  description: "Let AI Build. Let Risk Decide.",
};

// Phase 6: the Auth.js SessionProvider wraps the app so client components can read
// the signed-in user (AccountHeader, RiskAwareDemo). Session checks that gate
// routes happen in src/middleware.ts and on the server in each protected page.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-[#070b12] text-slate-100 antialiased">
        <AuthProvider>
          <AccountHeader />
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}
