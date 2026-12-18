import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import SessionProvider from './components/SessionProvider';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

// Set the saved appearance before paint, including on the sign-in page.
const initializeAppearance = `(() => {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  root.dataset.layout = 'classic';
  root.dataset.theme = 'system';
  try {
    if (localStorage.getItem('mba-copilot:layout') === 'modern') root.dataset.layout = 'modern';
    const theme = localStorage.getItem('mba-copilot:theme');
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  } catch {}
  const syncColor = () => {
    root.dataset.color = root.dataset.theme === 'system'
      ? (system.matches ? 'dark' : 'light')
      : root.dataset.theme;
  };
  syncColor();
  system.addEventListener('change', syncColor);
})();`;

export const metadata: Metadata = {
  title: 'MBA Copilot',
  description: 'Your personal AI assistant for MBA coursework',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: initializeAppearance }} />
      </head>
      <body className={`${inter.variable} font-sans antialiased`}>
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
