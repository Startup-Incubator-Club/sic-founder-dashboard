import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { ErrorReplay } from "@/components/ErrorReplay";
import "./globals.css";

// JetBrains Mono (headings, menu, numbers) is the club site's font. Plex Sans is for reading and typing.
// Both files live in the repo, so a build never waits on Google Fonts.
const mono = localFont({ src: "./fonts/jetbrains-mono.woff2", weight: "400 600", variable: "--font-mono", display: "swap", adjustFontFallback: false });
const sans = localFont({ src: "./fonts/plex-sans.woff2", weight: "400 600", variable: "--font-sans", display: "swap" });

export const viewport: Viewport = { themeColor: "#0b0a0f", colorScheme: "dark" };

export const metadata: Metadata = {
  title: "SIC Founder Dashboard",
  description: "SIC x Keshif founder dashboard",
  // On an iPhone home screen: its own app, named like the icon.
  appleWebApp: { capable: true, title: "SIC", statusBarStyle: "black" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${mono.variable} ${sans.variable}`}>
      <body>
        {children}
        <ErrorReplay />
      </body>
    </html>
  );
}
