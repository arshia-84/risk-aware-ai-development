import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Risk-Aware AI Development",
  description: "Let AI Build. Let Risk Decide.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-[#070b12] text-slate-100 antialiased">{children}</body>
    </html>
  );
}
