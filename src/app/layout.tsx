import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'STR Operations',
  description: 'Unified short-term rental management console',
  manifest: '/manifest.json',
  other: {
    'darkreader-lock': '',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'STR Ops',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-size="m" suppressHydrationWarning>
      <head>
        <meta name="darkreader-lock" />
      </head>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
