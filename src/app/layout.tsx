import type { Metadata, Viewport } from "next";
import "@fontsource/familjen-grotesk/400.css";
import "@fontsource/familjen-grotesk/500.css";
import "@fontsource/familjen-grotesk/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kovo: privacy for AI agents on BNB Chain",
  description:
    "Kovo is a privacy proxy for AI agents on BNB Chain. It hides your IP address through Nym, gives your agent a separate wallet for spending, and removes identifying details from its payments.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#FFFFFF" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
