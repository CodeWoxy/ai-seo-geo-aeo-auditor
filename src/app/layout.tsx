import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

function getSiteUrl(): URL {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.SITE_URL?.trim() ||
    "http://127.0.0.1:3000";
  try {
    return new URL(raw);
  } catch {
    return new URL("http://127.0.0.1:3000");
  }
}

const siteUrl = getSiteUrl();

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0F172A",
};

export const metadata: Metadata = {
  metadataBase: siteUrl,
  applicationName: "AI SEO & GEO/AEO Auditor",
  title: {
    default: "AI SEO & GEO/AEO Auditor | CodeWoxy",
    template: "%s | AI SEO & GEO/AEO Auditor",
  },
  description:
    "Self-hostable technical SEO, On-Page, E-E-A-T, Schema.org, and GEO/AEO auditor with headless Chromium telemetry and AI-assisted remediation by CodeWoxy.",
  keywords: [
    "SEO Auditor",
    "GEO Auditor",
    "AEO Auditor",
    "Technical SEO",
    "Generative Engine Optimization",
    "Answer Engine Optimization",
    "llms.txt",
    "Schema.org",
    "Core Web Vitals",
    "CodeWoxy",
  ],
  authors: [{ name: "Mirza Amin", url: "https://codewoxy.com" }],
  creator: "Mirza Amin",
  publisher: "CodeWoxy",
  alternates: {
    canonical: "/",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-snippet": -1,
      "max-image-preview": "large",
      "max-video-preview": -1,
    },
  },
  openGraph: {
    type: "website",
    locale: "en_US",
    url: "/",
    siteName: "AI SEO & GEO/AEO Auditor",
    title: "AI SEO & GEO/AEO Auditor | CodeWoxy",
    description:
      "Deterministic crawl telemetry and multi-agent SEO, GEO, and AEO diagnostics with copy-ready fixes, llms.txt, and JSON-LD generation.",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        type: "image/png",
        alt: "AI SEO & GEO/AEO Auditor — Search & AI Answer Engine Diagnostics by CodeWoxy",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "AI SEO & GEO/AEO Auditor | CodeWoxy",
    description:
      "Deterministic + multi-agent technical SEO, GEO, and AEO audits built by Mirza Amin at CodeWoxy.",
    images: ["/og-image.png"],
  },
  other: {
    company: "CodeWoxy",
  },
};

const appJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "AI SEO & GEO/AEO Auditor",
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Cross-platform",
  url: siteUrl.origin,
  image: `${siteUrl.origin}/og-image.png`,
  description:
    "Self-hostable technical SEO, On-Page, E-E-A-T, Schema.org, and GEO/AEO website auditor.",
  author: {
    "@type": "Person",
    name: "Mirza Amin",
    url: "https://codewoxy.com",
  },
  publisher: {
    "@type": "Organization",
    name: "CodeWoxy",
    url: "https://codewoxy.com",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-screen bg-[#F6F7FA] font-sans text-slate-900 antialiased selection:bg-blue-100 selection:text-blue-900">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(appJsonLd) }}
        />
        {children}
      </body>
    </html>
  );
}
