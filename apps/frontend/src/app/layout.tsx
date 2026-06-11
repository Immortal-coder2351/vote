import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { MainHeader } from '@/components/layout/MainHeader';
import { Providers } from '@/components/Providers';
import { PageTransition } from '@/components/PageTransition';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'Online Voting System',
  description: 'Secure, government-grade digital voting for Indian citizens',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <Providers>
          <MainHeader />
          <PageTransition>
            {children}
          </PageTransition>
        </Providers>
      </body>
    </html>
  );
}
