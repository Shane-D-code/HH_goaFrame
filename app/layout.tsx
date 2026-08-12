import type { Metadata } from "next";
import { Bodoni_Moda, Space_Mono } from "next/font/google";
import "@/styles/globals.css";

const bodoni = Bodoni_Moda({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800", "900"],
  style: ["normal", "italic"],
  variable: "--font-bodoni",
  display: "swap",
});

const spaceMono = Space_Mono({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-space",
  display: "swap",
});

export const metadata: Metadata = {
  title: "HH Goa 2026 — Frame Your Build",
  description:
    "Turn your photo into an HH Goa 2026 builder stamp. 100% local — your photo never leaves your device.",
  metadataBase: new URL("https://hhgoa.dev"),
  openGraph: {
    title: "HH Goa 2026 — Frame Your Build",
    description: "Turn your photo into an HH Goa 2026 builder stamp.",
    type: "website",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${bodoni.variable} ${spaceMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
