import { useState } from 'react';

export const metadata = {
  title: 'AXRNET App Router',
  description: 'Real React hydration and client-side navigation.',
};

export default function HomePage() {
  const [count, setCount] = useState(0);
  return <main className="content">
    <p className="eyebrow">FULL-STACK TYPESCRIPT FRAMEWORK</p>
    <h1>AXRNET App Router</h1>
    <p>This page is server-rendered by React and hydrated in the browser.</p>
    <button type="button" onClick={() => setCount((value) => value + 1)}>Increment: {count}</button>
    <p><a href="/about">About</a> · <a href="/blog/hello-world">Dynamic blog route</a></p>
  </main>;
}
