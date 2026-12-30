import type { Metadata } from "next";
import { ErrorReplay } from "@/components/ErrorReplay";
import "./globals.css";

export const metadata: Metadata = {
  title: "SIC Founder Dashboard",
  description: "SIC x Keshif founder dashboard",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        {children}
        <ErrorReplay />
      </body>
    </html>
  );
}
