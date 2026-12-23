import { RootProvider } from 'fumadocs-ui/provider/next';
import type { Metadata } from 'next';
import { DM_Mono, DM_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-dm-sans',
  display: 'swap',
});

const dmMono = DM_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-dm-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'offdot.time Documentation',
  description: 'Documentation for offdot.time — employee time tracking and workforce management',
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: '/apple-touch-icon.png',
  },
  openGraph: {
    title: 'offdot.time Documentation',
    description: 'Documentation for offdot.time — employee time tracking and workforce management',
    siteName: 'offdot.time Docs',
    type: 'website',
    images: [{ url: '/og-image.png', width: 1200, height: 630, alt: 'offdot.time Documentation' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'offdot.time Documentation',
    description: 'Documentation for offdot.time — employee time tracking and workforce management',
    images: ['/og-image.png'],
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html className={`${dmSans.variable} ${dmMono.variable}`} lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-fd-background font-sans text-fd-foreground antialiased">
        <RootProvider>{children}</RootProvider>
      </body>
    </html>
  );
}
