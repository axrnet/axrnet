import type { ReactNode } from 'react';

export const metadata = {
  title: { default: 'AXRNET App Router', template: '%s | AXRNET' },
  description: 'A real Vite + React application served by AXRNET.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <div className="site-shell">
    <header><strong>AXRNET</strong><nav><a href="/">Home</a><a href="/about">About</a><a href="/blog/hello-world">Blog</a></nav></header>
    {children}
    <footer>Rendered by AXRNET and Vite.</footer>
  </div>;
}
