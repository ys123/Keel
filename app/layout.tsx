import type { Metadata } from "next";
import localFont from "next/font/local";
import {Toaster} from "@/components/ui/sonner";
import "./globals.css";

// Latin subsets distributed under the OFL. A build never needs a font service.
const jakarta = localFont({
  src: "./fonts/jakarta.woff2",
  weight: "200 800",
  display: "swap",
  variable: "--font-jakarta",
});

const plexMono = localFont({
  src: [
    { path: "./fonts/plex-400.woff2", weight: "400" },
    { path: "./fonts/plex-500.woff2", weight: "500" },
    { path: "./fonts/plex-600.woff2", weight: "600" },
  ],
  display: "swap",
  variable: "--font-plex-mono",
});

export const metadata: Metadata = {
  title: "Keel",
  description: "Keel: a self-hosted ledger, order card and review for one weekly buy.",
  // Private instance: keep it out of search engines
  robots: { index: false, follow: false },
};

export default function RootLayout({
                                       children,
                                   }: Readonly<{
    children: React.ReactNode;
}>) {
    return (
        <html lang="en" className="dark" suppressHydrationWarning>
            <body
                className={`${jakarta.variable} ${plexMono.variable} font-sans antialiased`}
            >
                {children}
                <Toaster/>
            </body>
        </html>
    );
}
