import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/roboto/wght.css';
import './vasu.css';

export const metadata: Metadata = {
  title: 'Vasu, your own voice assistant',
  description: 'Talk to Vasu in your browser, or let it work your Android tablet and phone.',
};
export const viewport: Viewport = { themeColor: '#050a12', colorScheme: 'dark' };

export default function VasuLayout({ children }: { children: React.ReactNode }) {
  return <div className="vasu">{children}</div>;
}
