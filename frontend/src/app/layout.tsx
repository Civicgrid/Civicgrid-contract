import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Civicgrid — Decentralized Energy & Identity",
  description:
    "P2P energy trading, on-chain identity, and DAO treasury on Stellar/Soroban.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
