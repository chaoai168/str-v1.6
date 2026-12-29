import type { Metadata } from 'next';

/**
 * Public Guest Check-In Layout.
 * Explicitly overrides manifest: null so checkin.hokkaidoseasons.com never requests
 * the Ops PWA /manifest.json (which is blocked by Cloudflare WAF & middleware).
 */
export const metadata: Metadata = {
  title: 'Guest Pre-Arrival Check-In | Hokkaido Seasons',
  description: 'Pre-arrival statutory guest registration for Hokkaido Seasons properties.',
  manifest: null,
  robots: {
    index: false,
    follow: false,
  },
};

export default function CheckinLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#14191F] antialiased">
      {children}
    </div>
  );
}
