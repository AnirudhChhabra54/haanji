import type { Metadata, Viewport } from 'next';
import { DM_Sans, Fraunces, JetBrains_Mono, Rozha_One } from 'next/font/google';
import type { ReactNode } from 'react';
import { AppProvider } from '@/components/app-provider';
import { Nav } from '@/components/nav';
import './globals.css';

// latin-ext has the rupee sign.
const sans = DM_Sans({ subsets: ['latin', 'latin-ext'], variable: '--font-dm-sans' });
const display = Fraunces({ subsets: ['latin', 'latin-ext'], axes: ['SOFT', 'WONK'], variable: '--font-fraunces' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-jetbrains' });
const stamp = Rozha_One({ subsets: ['devanagari'], weight: '400', variable: '--font-rozha' });

const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();

export const metadata: Metadata = {
  // The public address, for absolute links in page metadata. Vercel's own URL is the default there.
  ...(appUrl ? { metadataBase: new URL(appUrl) } : {}),
  title: { default: 'Haanji: food ordering that asks first', template: '%s | Haanji' },
  description:
    'Order food by chat or voice in English or Hinglish. Every dish is checked against your diet, allergies and budget, and nothing is ordered until you confirm.',
};
export const viewport: Viewport = { themeColor: '#FBF7F0' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN" className={`${sans.variable} ${display.variable} ${mono.variable} ${stamp.variable}`}>
      <body className="font-sans antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:font-semibold"
        >
          Skip to content
        </a>
        <AppProvider>
          <Nav />
          {children}
        </AppProvider>
      </body>
    </html>
  );
}
