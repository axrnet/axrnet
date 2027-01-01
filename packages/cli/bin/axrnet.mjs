#!/usr/bin/env node
import { mkdir, writeFile, access, readFile, cp, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);

async function loadProjectEnvironment() {
  const envPath = resolve(process.cwd(), '.env');
  try { await access(envPath, constants.F_OK); }
  catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  if (typeof process.loadEnvFile !== 'function') throw new Error('This Node.js version does not support loading .env files.');
  process.loadEnvFile(envPath);
}

async function write(target, content) {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, { flag: 'wx' });
}

async function createProject(name) {
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name === '.' || name === '..') {
    throw new Error('Usage: axrnet create <project-name>');
  }
  const target = resolve(process.cwd(), name);
  try {
    await access(join(target, 'package.json'), constants.F_OK);
    throw new Error(`Project already exists: ${target}`);
  } catch (error) {
    if (error?.message?.startsWith('Project already exists')) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }

  const packageJson = {
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: { dev: 'axrnet dev', build: 'axrnet build', prerender: 'axrnet prerender', start: 'axrnet start', typecheck: 'tsc --noEmit' },
    dependencies: {
      '@axrnet/app': '^0.9.7',
      '@axrnet/core': '^0.9.7',
      '@axrnet/cli': '^0.9.7',
      '@axrnet/node-adapter': '^0.9.7',
      '@axrnet/react': '^0.9.7',
      '@axrnet/ssr': '^0.9.7',
      '@axrnet/vite': '^0.9.7',
      '@axrnet/seo': '^0.9.7',
      '@axrnet/images': '^0.9.7',
      react: '^19.0.0',
      'react-dom': '^19.0.0',
      '@fortawesome/fontawesome-free': '^7.3.1',
    },
    devDependencies: {
      '@types/node': '^22.0.0',
      '@types/react': '^19.0.0',
      '@types/react-dom': '^19.0.0',
      typescript: '^7.0.2',
      vite: '^6.0.0',
      '@vitejs/plugin-react': '^4.3.4',
    },
  };

  const files = [
    ['package.json', `${JSON.stringify(packageJson, null, 2)}\n`],
    ['tsconfig.json', String.raw`{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "esModuleInterop": true,
    "allowSyntheticDefaultImports": true,
    "strict": true,
    "noEmit": true,
    "types": ["vite/client", "node"],
    "skipLibCheck": true
  },
  "include": ["app", "src", "vite.config.ts", "axrnet.config.ts"]
}
`],
    ['vite.config.ts', String.raw`import react from '@vitejs/plugin-react';
import { createAxrnetViteConfig } from '@axrnet/vite';

export default createAxrnetViteConfig({
  plugins: [react()],
  host: '127.0.0.1',
  port: 3000,
});
`],
    ['axrnet.config.ts', String.raw`export default {
  appDirectory: 'app',
  clientEntry: 'src/entry-client.tsx',
  serverEntry: 'src/entry-server.tsx',
  outputDirectory: '.axrnet',
  rendering: 'react',
} as const;
`],
    ['app/layout.tsx', String.raw`import type { ReactNode } from 'react';
import '../src/styles.css';

export const metadata = {
  title: 'AXRNET application',
  description: 'A website built with AXRNET',
  icons: '/favicon.ico',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <div className="site-layout">{children}</div>;
}
`],
    ['app/page.tsx', String.raw`import { useEffect, useState } from 'react';

type Language = 'en' | 'fa';

const translations = {
  en: {
    language: 'Language',
    navFeatures: 'Features',
    navQuickStart: 'Quick start',
    navAbout: 'About',
    eyebrow: 'MODULAR FULL-STACK TYPESCRIPT FRAMEWORK',
    heroTitle: 'Your website starts here.',
    heroLead: 'Build modern websites with a file-based App Router, React rendering, Vite-powered development and a modular TypeScript backend.',
    getStarted: 'Get started',
    exploreFeatures: 'Explore features',
    version: 'Pre-1.0 · Version 0.9.7',
    featuresEyebrow: 'THE TOOLKIT',
    featuresTitle: 'Everything has a place.',
    featuresLead: 'A modular foundation. Use the parts your application needs and keep the rest optional.',
    featureRoutingTitle: 'File-based App Router',
    featureRouting: 'Organize pages, layouts, loading and error states, dynamic routes and API endpoints with a clear app directory.',
    featureReactTitle: 'React SSR & hydration',
    featureReact: 'Render pages on the server and hydrate them in the browser. Opt-in streaming is available with a compatible React runtime.',
    featureViteTitle: 'Vite development workflow',
    featureVite: 'Use Vite for the development server, HMR and separate client and server production builds.',
    featureStaticTitle: 'Static generation',
    featureStatic: 'Prerender eligible routes. Dynamic routes can declare generateStaticParams() to provide their paths.',
    featureModulesTitle: 'Modular packages',
    featureModules: 'Choose from focused packages for data access, authentication, cache, queues, storage, SEO and more.',
    featureAdaptersTitle: 'Integration adapters',
    featureAdapters: 'Connect optional database, Redis, mail and storage adapters when your application needs them.',
    quickEyebrow: 'FROM ZERO TO RUNNING',
    quickTitle: 'Quick start',
    quickLead: 'Create a project, install its dependencies and start the development server.',
    createStep: 'Create a new project',
    installStep: 'Install dependencies',
    runStep: 'Start development',
    productionTitle: 'Production commands',
    productionLead: 'Build once, then run the production server or generate a static output.',
    structureTitle: 'A familiar project structure',
    structureLead: 'Start with the routes you need. Add layouts, API handlers and shared code as your application grows.',
    guideTitle: 'A small interactive check',
    guideLead: 'This button is hydrated by React. Click it to confirm that client-side interaction is working.',
    counter: 'Increment',
    aboutLink: 'About this project',
    articleLink: 'Example article',
    noteTitle: 'Know what is included',
    noteText: 'AXRNET 0.9.7 is a pre-1.0 release. React Server Components and the Flight protocol are not implemented. Optional services need their own configuration and environment-specific testing.',
    footer: 'Built with AXRNET',
  },
  fa: {
    language: 'زبان',
    navFeatures: 'قابلیت‌ها',
    navQuickStart: 'شروع سریع',
    navAbout: 'درباره',
    eyebrow: 'فریم‌ورک ماژولار فول‌استک تایپ‌اسکریپت',
    heroTitle: 'وب‌سایت شما از اینجا شروع می‌شود.',
    heroLead: 'با مسیریابی مبتنی بر فایل، رندر React، محیط توسعه Vite و هسته بک‌اند ماژولار تایپ‌اسکریپت، وب‌سایت‌های مدرن بسازید.',
    getStarted: 'شروع کنید',
    exploreFeatures: 'مشاهده قابلیت‌ها',
    version: 'نسخه پیش از ۱.۰ · نسخه 0.9.7',
    featuresEyebrow: 'ابزارهای توسعه',
    featuresTitle: 'همه‌چیز ساختار مشخصی دارد.',
    featuresLead: 'یک هسته ماژولار در اختیار دارید؛ فقط بخش‌هایی را استفاده کنید که برنامه شما به آن‌ها نیاز دارد.',
    featureRoutingTitle: 'مسیریابی مبتنی بر فایل',
    featureRouting: 'صفحه‌ها، چیدمان‌ها، وضعیت بارگذاری و خطا، مسیرهای پویا و APIها را در پوشه‌ای منظم مدیریت کنید.',
    featureReactTitle: 'رندر سمت سرور و Hydration در React',
    featureReact: 'صفحه‌ها را در سرور رندر و در مرورگر Hydrate کنید. رندر جریانی نیز با فعال‌سازی اختیاری و Runtime سازگار React در دسترس است.',
    featureViteTitle: 'روند توسعه با Vite',
    featureVite: 'از سرور توسعه Vite، قابلیت HMR و خروجی‌های مستقل Client و Server برای Production استفاده کنید.',
    featureStaticTitle: 'تولید صفحات استاتیک',
    featureStatic: 'مسیرهای قابل تولید را پیش‌رندر کنید. مسیرهای پویا می‌توانند با generateStaticParams() آدرس‌های خود را معرفی کنند.',
    featureModulesTitle: 'بسته‌های ماژولار',
    featureModules: 'از بسته‌های مستقل برای دیتابیس، احراز هویت، کش، صف پردازش، ذخیره‌سازی، SEO و قابلیت‌های دیگر استفاده کنید.',
    featureAdaptersTitle: 'آداپترهای اتصال',
    featureAdapters: 'هر زمان نیاز داشتید، آداپترهای اختیاری دیتابیس، Redis، ایمیل و فضای ذخیره‌سازی را متصل کنید.',
    quickEyebrow: 'از شروع تا اجرای پروژه',
    quickTitle: 'شروع سریع',
    quickLead: 'پروژه را بسازید، وابستگی‌ها را نصب کنید و سرور توسعه را اجرا کنید.',
    createStep: 'ساخت پروژه جدید',
    installStep: 'نصب وابستگی‌ها',
    runStep: 'اجرای محیط توسعه',
    productionTitle: 'دستورهای محیط عملیاتی',
    productionLead: 'ابتدا پروژه را Build کنید؛ سپس سرور Production را اجرا یا خروجی استاتیک تولید کنید.',
    structureTitle: 'ساختار آشنای پروژه',
    structureLead: 'با مسیرهای موردنیاز شروع کنید و هم‌زمان با رشد برنامه، Layout، API و کدهای مشترک را اضافه کنید.',
    guideTitle: 'آزمایش تعاملی',
    guideLead: 'این دکمه با React در مرورگر فعال می‌شود. آن را بزنید تا کارکرد تعامل سمت کاربر را بررسی کنید.',
    counter: 'افزایش شمارنده',
    aboutLink: 'درباره پروژه',
    articleLink: 'مقاله نمونه',
    noteTitle: 'محدوده قابلیت‌ها را بشناسید',
    noteText: 'AXRNET نسخه 0.9.7 و پیش از انتشار پایدار ۱.۰ است. React Server Components و پروتکل Flight پیاده‌سازی نشده‌اند. سرویس‌های اختیاری به تنظیمات و آزمون متناسب با محیط خود نیاز دارند.',
    footer: 'ساخته‌شده با AXRNET',
  },
} as const;

export const metadata = {
  title: 'AXRNET | Full-Stack TypeScript Framework',
  description: 'Build modular full-stack TypeScript websites with AXRNET.',
};

export default function HomePage() {
  const [language, setLanguage] = useState<Language>('en');
  const [count, setCount] = useState(0);
  const t = translations[language];
  const isPersian = language === 'fa';

  useEffect(() => {
    try {
      if (window.localStorage.getItem('axrnet-language') === 'fa') {
        setLanguage('fa');
        document.documentElement.lang = 'fa';
        document.documentElement.dir = 'rtl';
      }
    } catch {
      // Language selection still works when browser storage is unavailable.
    }
  }, []);

  function changeLanguage(next: Language) {
    setLanguage(next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'fa' ? 'rtl' : 'ltr';
    try {
      window.localStorage.setItem('axrnet-language', next);
    } catch {
      // Keep the selected language for the current page even without storage.
    }
  }

  return <main className="shell site-home" lang={language} dir={isPersian ? 'rtl' : 'ltr'}>
    <header className="home-header">
      <a className="brand" href="/" aria-label="AXRNET home"><img className="brand-logo" src="/axrnet-logo.svg" alt="" width={38} height={38} /><span>AXRNET</span></a>
      <nav className="home-nav" aria-label={isPersian ? 'ناوبری اصلی' : 'Main navigation'}>
        <a href="#features"><i className="fa-solid fa-layer-group" aria-hidden="true" />{t.navFeatures}</a>
        <a href="#quick-start"><i className="fa-solid fa-bolt" aria-hidden="true" />{t.navQuickStart}</a>
        <a href="/about"><i className="fa-solid fa-circle-info" aria-hidden="true" />{t.navAbout}</a>
      </nav>
      <div className="language-switch" role="group" aria-label={t.language}>
        <button type="button" className={!isPersian ? 'language-active' : ''} aria-pressed={!isPersian} onClick={() => changeLanguage('en')}>English</button>
        <button type="button" className={isPersian ? 'language-active' : ''} aria-pressed={isPersian} onClick={() => changeLanguage('fa')}>فارسی</button>
      </div>
    </header>

    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-copy">
        <p className="eyebrow">{t.eyebrow}</p>
        <h1 id="hero-title">{t.heroTitle}</h1>
        <p className="lead">{t.heroLead}</p>
        <div className="hero-actions">
          <a className="button button-primary" href="#quick-start">{t.getStarted}<i className="fa-solid fa-arrow-right" aria-hidden="true" /></a>
          <a className="button button-quiet" href="#features"><i className="fa-solid fa-compass" aria-hidden="true" />{t.exploreFeatures}</a>
        </div>
        <p className="version-note"><span className="status-dot" />{t.version}</p>
      </div>
      <div className="hero-art" aria-hidden="true">
        <div className="orbit orbit-one" />
        <div className="orbit orbit-two" />
        <div className="hero-core"><img src="/axrnet-logo.svg" alt="AXRNET" /></div>
        <span className="orbit-chip chip-one">TS</span>
        <span className="orbit-chip chip-two">SSR</span>
        <span className="orbit-chip chip-three">API</span>
      </div>
    </section>

    <section className="content-section" id="features" aria-labelledby="features-title">
      <div className="section-heading">
        <p className="eyebrow">{t.featuresEyebrow}</p>
        <h2 id="features-title">{t.featuresTitle}</h2>
        <p>{t.featuresLead}</p>
      </div>
      <div className="feature-grid">
        <article className="feature-card"><span className="feature-icon"><i className="fa-solid fa-route" aria-hidden="true" /></span><h3>{t.featureRoutingTitle}</h3><p>{t.featureRouting}</p></article>
        <article className="feature-card"><span className="feature-icon"><i className="fa-solid fa-atom" aria-hidden="true" /></span><h3>{t.featureReactTitle}</h3><p>{t.featureReact}</p></article>
        <article className="feature-card"><span className="feature-icon"><i className="fa-solid fa-bolt" aria-hidden="true" /></span><h3>{t.featureViteTitle}</h3><p>{t.featureVite}</p></article>
        <article className="feature-card"><span className="feature-icon"><i className="fa-solid fa-file-code" aria-hidden="true" /></span><h3>{t.featureStaticTitle}</h3><p>{t.featureStatic}</p></article>
        <article className="feature-card"><span className="feature-icon"><i className="fa-solid fa-cubes" aria-hidden="true" /></span><h3>{t.featureModulesTitle}</h3><p>{t.featureModules}</p></article>
        <article className="feature-card"><span className="feature-icon"><i className="fa-solid fa-plug" aria-hidden="true" /></span><h3>{t.featureAdaptersTitle}</h3><p>{t.featureAdapters}</p></article>
      </div>
    </section>

    <section className="content-section quick-section" id="quick-start" aria-labelledby="quick-title">
      <div className="section-heading">
        <p className="eyebrow">{t.quickEyebrow}</p>
        <h2 id="quick-title">{t.quickTitle}</h2>
        <p>{t.quickLead}</p>
      </div>
      <div className="guide-grid">
        <article className="guide-card">
          <span className="step-number"><i className="fa-solid fa-terminal" aria-hidden="true" /></span><h3>{t.createStep}</h3>
          <pre dir="ltr"><code>npm create axrnet@0.9.7 -- my-website</code></pre>
        </article>
        <article className="guide-card">
          <span className="step-number"><i className="fa-solid fa-download" aria-hidden="true" /></span><h3>{t.installStep}</h3>
          <pre dir="ltr"><code>cd my-website{ '\n' }pnpm install</code></pre>
        </article>
        <article className="guide-card">
          <span className="step-number"><i className="fa-solid fa-rocket" aria-hidden="true" /></span><h3>{t.runStep}</h3>
          <pre dir="ltr"><code>pnpm dev</code></pre>
        </article>
      </div>
      <div className="production-guide">
        <div><h3>{t.productionTitle}</h3><p>{t.productionLead}</p></div>
        <pre dir="ltr"><code>pnpm build{ '\n' }pnpm start{ '\n' }pnpm prerender</code></pre>
      </div>
    </section>

    <section className="content-section structure-section" aria-labelledby="structure-title">
      <div className="structure-copy">
        <p className="eyebrow">{isPersian ? 'راهنمای پوشه‌ها' : 'PROJECT MAP'}</p>
        <h2 id="structure-title">{t.structureTitle}</h2>
        <p>{t.structureLead}</p>
      </div>
      <pre className="tree-code" dir="ltr"><code>{'app/\n  page.tsx\n  about/page.tsx\n  blog/[slug]/page.tsx\n  api/health/route.ts\nsrc/\n  entry-client.tsx\n  entry-server.tsx\n  styles.css'}</code></pre>
    </section>

    <section className="interaction-panel" aria-labelledby="guide-title">
      <div><p className="eyebrow">{isPersian ? 'بررسی عملکرد' : 'TRY IT'}</p><h2 id="guide-title">{t.guideTitle}</h2><p>{t.guideLead}</p></div>
      <button className="button button-primary counter-button" type="button" onClick={() => setCount((value) => value + 1)}><i className="fa-solid fa-plus" aria-hidden="true" />{t.counter}: {count}</button>
    </section>

    <aside className="release-note">
      <span className="release-mark"><i className="fa-solid fa-circle-info" aria-hidden="true" /></span><div><h2>{t.noteTitle}</h2><p>{t.noteText}</p></div>
    </aside>

    <footer className="home-footer">
      <a className="brand footer-brand" href="/"><img className="brand-logo" src="/axrnet-logo.svg" alt="" width={32} height={32} /><span>AXRNET</span></a>
      <span>{t.footer} · 0.9.7</span>
      <nav aria-label={isPersian ? 'پیوندهای نمونه' : 'Example links'}><a href="/about">{t.aboutLink}</a><a href="/blog/hello-world">{t.articleLink}</a></nav>
    </footer>
  </main>;
}`],
    ['app/about/page.tsx', String.raw`import { useEffect, useState } from 'react';

type Language = 'en' | 'fa';

export const metadata = { title: 'About | AXRNET' };

const translations = {
  en: {
    language: 'Language',
    title: 'About',
    intro: 'This page is routed from app/about/page.tsx.',
    detail: 'AXRNET is a modular TypeScript full-stack framework. This starter project is a place to explore its App Router, React rendering and Vite-powered workflow.',
    back: 'Back home',
  },
  fa: {
    language: 'زبان',
    title: 'درباره AXRNET',
    intro: 'این صفحه از مسیر app/about/page.tsx بارگذاری می‌شود.',
    detail: 'AXRNET یک فریم‌ورک ماژولار فول‌استک مبتنی بر TypeScript است. در این پروژه نمونه می‌توانید مسیریاب App Router، رندر React و روند توسعه مبتنی بر Vite را بررسی کنید.',
    back: 'بازگشت به خانه',
  },
} as const;

export default function AboutPage() {
  const [language, setLanguage] = useState<Language>('en');
  const t = translations[language];

  useEffect(() => {
    try {
      if (window.localStorage.getItem('axrnet-language') === 'fa') {
        setLanguage('fa');
        document.documentElement.lang = 'fa';
        document.documentElement.dir = 'rtl';
      }
    } catch {
      // Keep the default language when browser storage is unavailable.
    }
  }, []);

  function changeLanguage(next: Language) {
    setLanguage(next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'fa' ? 'rtl' : 'ltr';
    try {
      window.localStorage.setItem('axrnet-language', next);
    } catch {
      // The selection remains active for this page.
    }
  }

  return <main className="shell site-home about-page" lang={language} dir={language === 'fa' ? 'rtl' : 'ltr'}>
    <header className="home-header">
      <a className="brand" href="/"><img className="brand-logo" src="/axrnet-logo.svg" alt="" width={38} height={38} /><span>AXRNET</span></a>
      <div className="language-switch" role="group" aria-label={t.language}>
        <button type="button" className={language === 'en' ? 'language-active' : ''} aria-pressed={language === 'en'} onClick={() => changeLanguage('en')}>English</button>
        <button type="button" className={language === 'fa' ? 'language-active' : ''} aria-pressed={language === 'fa'} onClick={() => changeLanguage('fa')}>فارسی</button>
      </div>
    </header>
    <section className="about-card">
      <p className="eyebrow">{language === 'fa' ? 'درباره فریم‌ورک' : 'ABOUT THE FRAMEWORK'}</p>
      <h1>{t.title}</h1>
      <p className="lead">{t.intro}</p>
      <p>{t.detail}</p>
      <a className="button button-primary" href="/">{t.back}</a>
    </section>
  </main>;
}`],
    ['app/blog/[slug]/page.tsx', String.raw`import { useEffect, useState } from 'react';

type Language = 'en' | 'fa';

export function generateStaticParams() {
  return [
    { slug: 'getting-started' },
    { slug: 'hello-world' }
  ];
}

export const metadata = (context: { params: { slug: string } }) => ({
  title: (context.params.slug === 'getting-started' ? 'Getting started with AXRNET' : 'Hello, AXRNET!') + ' | AXRNET Blog',
  description: 'A short introduction to building websites with AXRNET.',
});

export async function loader(context: { params: { slug: string } }) {
  return { slug: context.params.slug };
}

const translations = {
  en: {
    home: 'Home', about: 'About', language: 'Language', blog: 'Blog',
    category: 'STARTER GUIDE', version: 'AXRNET 0.9.7',
    helloTitle: 'Hello, AXRNET!',
    helloLead: 'A clean starting point for your next full-stack TypeScript website.',
    helloIntro: 'Welcome to your new AXRNET project. This starter gives you a practical foundation for building a full-stack TypeScript website with a file-based App Router, React rendering and a Vite-powered workflow.',
    startTitle: 'Getting started with AXRNET',
    startLead: 'Create a project, install its dependencies and run your first development server.',
    startIntro: 'AXRNET keeps the application structure explicit and modular. Start with the generated pages, then add routes, layouts and server features as your project grows.',
    whatTitle: 'A practical project structure',
    whatText: 'Your pages live in the app directory. Shared browser and server entry points live in src, while public files such as images, fonts and your logo belong in public.',
    runTitle: 'Run your project',
    runText: 'Use the following commands from the project directory. The development server supports Vite HMR; create a production build when you are ready to deploy.',
    noteTitle: 'Make it yours',
    noteText: 'Replace public/axrnet-logo.svg with your own logo and add your licensed IRANSansWeb font files to public/fonts. The starter will use them automatically.',
    back: 'Back to home', readMore: 'Explore the starter',
  },
  fa: {
    home: 'خانه', about: 'درباره', language: 'زبان', blog: 'وبلاگ',
    category: 'راهنمای شروع', version: 'نسخه AXRNET 0.9.7',
    helloTitle: 'سلام، AXRNET!',
    helloLead: 'نقطه شروعی ساده و آماده برای ساخت وب‌سایت فول‌استک بعدی شما با TypeScript.',
    helloIntro: 'به پروژه جدید AXRNET خوش آمدید. این قالب، پایه‌ای کاربردی برای ساخت وب‌سایت فول‌استک TypeScript با مسیریابی مبتنی بر فایل، رندر React و روند توسعه مبتنی بر Vite در اختیار شما قرار می‌دهد.',
    startTitle: 'شروع کار با AXRNET',
    startLead: 'یک پروژه بسازید، وابستگی‌ها را نصب کنید و نخستین سرور توسعه خود را اجرا کنید.',
    startIntro: 'AXRNET ساختار برنامه را شفاف و ماژولار نگه می‌دارد. با صفحه‌های تولیدشده شروع کنید و هم‌زمان با رشد پروژه، مسیرها، چیدمان‌ها و قابلیت‌های سمت سرور را اضافه کنید.',
    whatTitle: 'ساختار کاربردی پروژه',
    whatText: 'صفحه‌ها در پوشه app قرار می‌گیرند. ورودی‌های مشترک مرورگر و سرور در src هستند و فایل‌های عمومی مانند تصویرها، فونت‌ها و لوگو در پوشه public قرار می‌گیرند.',
    runTitle: 'اجرای پروژه',
    runText: 'دستورهای زیر را در پوشه پروژه اجرا کنید. سرور توسعه از HMR در Vite پشتیبانی می‌کند؛ برای انتشار نیز ابتدا خروجی Production بسازید.',
    noteTitle: 'شخصی‌سازی پروژه',
    noteText: 'فایل public/axrnet-logo.svg را با لوگوی خود جایگزین کنید و فایل‌های فونت دارای مجوز IRANSansWeb را در public/fonts قرار دهید. قالب به‌صورت خودکار از آن‌ها استفاده می‌کند.',
    back: 'بازگشت به صفحه اصلی', readMore: 'مشاهده راهنمای قالب',
  },
} as const;

export default function BlogPage({ slug }: { slug: string }) {
  const [language, setLanguage] = useState<Language>('en');
  const isPersian = language === 'fa';
  const isGettingStarted = slug === 'getting-started';
  const t = translations[language];

  useEffect(() => {
    try {
      if (window.localStorage.getItem('axrnet-language') === 'fa') {
        setLanguage('fa');
        document.documentElement.lang = 'fa';
        document.documentElement.dir = 'rtl';
      }
    } catch {
      // The page remains usable when browser storage is unavailable.
    }
  }, []);

  function changeLanguage(next: Language) {
    setLanguage(next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'fa' ? 'rtl' : 'ltr';
    try { window.localStorage.setItem('axrnet-language', next); } catch {
      // Keep the selected language for this page.
    }
  }

  return <main className="shell site-home blog-page" lang={language} dir={isPersian ? 'rtl' : 'ltr'}>
    <header className="home-header">
      <a className="brand" href="/" aria-label="AXRNET home"><img className="brand-logo" src="/axrnet-logo.svg" alt="" width={38} height={38} /><span>AXRNET</span></a>
      <nav className="home-nav" aria-label={isPersian ? 'ناوبری اصلی' : 'Main navigation'}>
        <a href="/"><i className="fa-solid fa-house" aria-hidden="true" />{t.home}</a>
        <a href="/about"><i className="fa-solid fa-circle-info" aria-hidden="true" />{t.about}</a>
      </nav>
      <div className="language-switch" role="group" aria-label={t.language}>
        <button type="button" className={!isPersian ? 'language-active' : ''} aria-pressed={!isPersian} onClick={() => changeLanguage('en')}>English</button>
        <button type="button" className={isPersian ? 'language-active' : ''} aria-pressed={isPersian} onClick={() => changeLanguage('fa')}>فارسی</button>
      </div>
    </header>

    <article className="blog-article">
      <div className="blog-breadcrumb"><a href="/"><i className="fa-solid fa-house" aria-hidden="true" />{t.home}</a><i className="fa-solid fa-chevron-left breadcrumb-separator" aria-hidden="true" /><span>{t.blog}</span></div>
      <header className="blog-article-header">
        <div className="blog-label-row"><span className="blog-category"><i className="fa-solid fa-book-open" aria-hidden="true" />{t.category}</span><span className="blog-slug" data-testid="slug">/{slug}</span></div>
        <h1>{isGettingStarted ? t.startTitle : t.helloTitle}</h1>
        <p className="blog-lead">{isGettingStarted ? t.startLead : t.helloLead}</p>
        <div className="blog-meta"><span><i className="fa-solid fa-layer-group" aria-hidden="true" />{t.version}</span><span><i className="fa-solid fa-code" aria-hidden="true" />TypeScript</span></div>
      </header>

      <div className="blog-content">
        <p className="blog-intro">{isGettingStarted ? t.startIntro : t.helloIntro}</p>
        <section className="blog-content-section">
          <h2><i className="fa-solid fa-folder-tree" aria-hidden="true" />{t.whatTitle}</h2>
          <p>{t.whatText}</p>
          <pre dir="ltr"><code>{'app/\n  page.tsx\n  about/page.tsx\n  blog/[slug]/page.tsx\npublic/\n  axrnet-logo.svg\n  fonts/\nsrc/\n  styles.css'}</code></pre>
        </section>
        <section className="blog-content-section">
          <h2><i className="fa-solid fa-terminal" aria-hidden="true" />{t.runTitle}</h2>
          <p>{t.runText}</p>
          <pre dir="ltr"><code>{'pnpm install\npnpm dev\n\n# Production\npnpm build\npnpm start'}</code></pre>
        </section>
        <aside className="blog-callout"><i className="fa-solid fa-lightbulb" aria-hidden="true" /><div><h3>{t.noteTitle}</h3><p>{t.noteText}</p></div></aside>
        <div className="blog-actions"><a className="button button-primary" href="/">{t.back}<i className="fa-solid fa-arrow-left" aria-hidden="true" /></a><a className="button button-quiet" href="/about">{t.readMore}</a></div>
      </div>
    </article>

    <footer className="home-footer">
      <a className="brand footer-brand" href="/"><img className="brand-logo" src="/axrnet-logo.svg" alt="" width={32} height={32} /><span>AXRNET</span></a>
      <span>{t.version}</span>
      <nav aria-label={isPersian ? 'پیوندهای نمونه' : 'Example links'}><a href="/about">{t.about}</a><a href="/">{t.home}</a></nav>
    </footer>
  </main>;
}`],
    ['public/axrnet-logo.svg', String.raw`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" role="img" aria-labelledby="title">
  <title id="title">AXRNET mark</title>
  <defs>
    <linearGradient id="axrnet-gradient" x1="24" y1="20" x2="232" y2="238" gradientUnits="userSpaceOnUse">
      <stop stop-color="#927cf5"/><stop offset="1" stop-color="#5139bd"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="66" fill="url(#axrnet-gradient)"/>
  <g fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="13">
    <path d="M70 83 128 52l58 31v90l-58 31-58-31V83Z" opacity=".92"/>
    <path d="m70 83 58 34 58-34M128 117v87M70 173l58-56 58 56" opacity=".92"/>
  </g>
  <g fill="#fff"><circle cx="70" cy="83" r="12"/><circle cx="128" cy="52" r="12"/><circle cx="186" cy="83" r="12"/><circle cx="70" cy="173" r="12"/><circle cx="128" cy="204" r="12"/><circle cx="186" cy="173" r="12"/><circle cx="128" cy="117" r="13"/></g>
</svg>
`],
    ['public/fonts/README.txt', `IRANSansWeb font files\n\nPlace your properly licensed webfont files in this folder:\n- IRANSansWeb.woff2       (regular, weight 400)\n- IRANSansWeb_Bold.woff2  (bold, weight 700)\n\nOptional .woff fallbacks are also supported with the same file names.\nThe generated stylesheet uses these files automatically. If the files are not present, the browser falls back to the configured system fonts.\nDo not use or redistribute font files unless your font license allows it.\n`],
    ['app/api/health/route.ts', String.raw`export function GET() {
  return Response.json({ status: 'ok', framework: 'AXRNET' });
}
`],
    ['app/sitemap.xml/route.ts', String.raw`import { generateSitemap } from '@axrnet/seo';

export function GET() {
  const siteUrl = process.env.PUBLIC_SITE_URL ?? 'http://127.0.0.1:3000';
  const xml = generateSitemap([
    { url: '/', changeFrequency: 'weekly', priority: 1 },
    { url: '/about', changeFrequency: 'monthly', priority: 0.6 },
  ], { siteUrl });
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}
`],
    ['app/robots.txt/route.ts', String.raw`import { generateRobotsTxt } from '@axrnet/seo';

export function GET() {
  const siteUrl = process.env.PUBLIC_SITE_URL ?? 'http://127.0.0.1:3000';
  const text = generateRobotsTxt({ sitemap: new URL('/sitemap.xml', siteUrl).href });
  return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}
`],
    ['src/server-actions.ts', String.raw`/** Server-only action registry. Validate input and authorize every operation here. */
export const serverActions = {
  'demo.echo': async (input: unknown) => ({ received: input }),
};
`],
    ['src/entry-client.tsx', String.raw`import React from 'react';
import '@fortawesome/fontawesome-free/css/fontawesome.min.css';
import '@fortawesome/fontawesome-free/css/solid.min.css';
import '../src/styles.css';
import { hydrateRoot } from 'react-dom/client';
import { createAppManifest, type AppRouteModule } from '@axrnet/app';
import { hydrateReactRoute, readHydrationState, startReactNavigation } from '@axrnet/react';

async function bootstrapAxrnetClient(): Promise<void> {
  const modules = {
    ...import.meta.glob('/app/**/page.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/layout.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/loading.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/error.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/not-found.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/template.{js,jsx,ts,tsx,mjs}'),
  };
  const manifest = createAppManifest(Object.keys(modules).map((file) => file.replace(/^\//, '')));
  const state = readHydrationState<{ pathname: string; props: unknown }>(document);
  const container = document.getElementById('axrnet-root');
  if (!state || !container) return;

  const loadModule = async (file: string): Promise<AppRouteModule> => {
    const loader = modules['/' + file as keyof typeof modules] as (() => Promise<unknown>) | undefined;
    if (!loader) throw new Error('AXRNET client module not found: ' + file);
    return await loader() as AppRouteModule;
  };
  const root = await hydrateReactRoute({
    React,
    ReactDOMClient: { hydrateRoot },
    manifest,
    pathname: state.pathname,
    container,
    props: state.props,
    loadModule,
  });
  startReactNavigation({
    React,
    ReactDOMClient: { hydrateRoot },
    manifest,
    loadModule,
    initialRoot: root,
    prefetch: 'intent',
  });
}

void bootstrapAxrnetClient().catch((error: unknown) => {
  console.error('[AXRNET] Client bootstrap failed:', error);
});
`],
    ['src/entry-server.tsx', String.raw`import React from 'react';
import { renderToString } from 'react-dom/server';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createAppManifest, createAppRouter, type AppRouteModule } from '@axrnet/app';
import { createServerActionHandler } from '@axrnet/app/actions';
import { serverActions } from './server-actions';
import { createReactPageRenderer } from '@axrnet/react';
import { FileSystemPageCache } from '@axrnet/ssr/cache';
import { ViteAssets } from '@axrnet/vite';
import { createNodeServer, staticFiles } from '@axrnet/node-adapter';

const modules = import.meta.glob('/app/**/*.{js,jsx,ts,tsx,mjs}', { eager: true });
const files = Object.keys(modules).map((file) => file.replace(/^\//, ''));
const manifest = createAppManifest(files);
const clientManifest = JSON.parse(await readFile(resolve('.axrnet/client/.vite/manifest.json'), 'utf8'));
const clientAssets = new ViteAssets(clientManifest).resolve('src/entry-client.tsx');
const clientFile = clientManifest['src/entry-client.tsx']?.file;
if (!clientFile) throw new Error('AXRNET client entry is missing from the Vite manifest');

const renderPage = createReactPageRenderer({
  React,
  ReactDOMServer: { renderToString },
  clientEntry: '/' + clientFile,
  clientStyles: clientAssets.styles,
  clientPreloads: clientAssets.preloads,
  documentLanguage: process.env.AXRNET_LANG ?? 'en',
});
const actionSecret = process.env.AXRNET_ACTION_SECRET;
if (actionSecret && Buffer.byteLength(actionSecret) < 32) throw new Error('AXRNET_ACTION_SECRET must contain at least 32 bytes.');
const actionHandler = actionSecret ? createServerActionHandler({ secret: actionSecret, actions: serverActions }) : undefined;
const app = createAppRouter({
  manifest,
  loadModule: async (file) => {
    const module = modules['/' + file];
    if (!module) throw new Error('AXRNET server module not found: ' + file);
    return module as AppRouteModule;
  },
  renderPage,
  pageCache: new FileSystemPageCache({ directory: resolve('.axrnet/cache') }),
  ...(actionHandler ? { serverActions: { handle: actionHandler } } : {}),
});
const server = createNodeServer(app, {
  host: process.env.HOST ?? '0.0.0.0',
  port: Number(process.env.PORT ?? 3000),
});
server.useMiddleware(staticFiles({ root: resolve('.axrnet/client/assets'), prefix: '/assets/', immutable: true, maxAge: 31536000 }));
server.useMiddleware(staticFiles({ root: resolve('.axrnet/client'), maxAge: 3600 }));
const handle = await server.listen();
console.log('AXRNET production server running at http://' + handle.address.host + ':' + handle.address.port);

// Drain active HTTP requests before the generated production process exits.
let shutdownPromise: Promise<void> | undefined;
const shutdown = () => {
  if (shutdownPromise) return shutdownPromise;
  process.off('SIGINT', shutdown);
  process.off('SIGTERM', shutdown);
  shutdownPromise = handle.close().then(() => {
    console.log('AXRNET production server stopped.');
  }).catch((error) => {
    console.error('AXRNET production server shutdown failed:', error);
    process.exitCode = 1;
  });
  return shutdownPromise;
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
`],
    ['src/styles.css', String.raw`@font-face {
  font-family: 'IRANSansWeb';
  src: url('/fonts/IRANSansWeb.woff2') format('woff2'), url('/fonts/IRANSansWeb.woff') format('woff');
  font-style: normal;
  font-weight: 400;
  font-display: swap;
}
@font-face {
  font-family: 'IRANSansWeb';
  src: url('/fonts/IRANSansWeb_Bold.woff2') format('woff2'), url('/fonts/IRANSansWeb_Bold.woff') format('woff');
  font-style: normal;
  font-weight: 700;
  font-display: swap;
}

:root {
  font-family: 'IRANSansWeb', Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #172033;
  background: #f6f5fb;
  font-synthesis: none;
  text-rendering: optimizeLegibility;
}

* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; min-width: 320px; }
a { color: inherit; }
button { font: inherit; }
i.fa-solid, i.fa-regular, i.fa-brands { line-height: 1; }
.site-layout { min-height: 100vh; }
.shell { max-width: 1180px; margin: 0 auto; padding: 0 34px; }
.site-home { --ink: #172033; --muted: #68728a; --purple: #6951d8; --line: #e5e2f0; color: var(--ink); padding-top: 22px; padding-bottom: 28px; }
.site-home[dir="rtl"] { font-family: 'IRANSansWeb', Tahoma, "Segoe UI", Arial, sans-serif; }
.site-home[dir="rtl"] .eyebrow { letter-spacing: 0; }
.home-header { min-height: 58px; display: flex; align-items: center; gap: 24px; justify-content: space-between; }
.brand { display: inline-flex; align-items: center; gap: 10px; text-decoration: none; font-weight: 900; letter-spacing: .06em; font-size: 18px; }
.brand-logo { display: block; flex: 0 0 auto; width: 38px; height: 38px; object-fit: contain; }
.footer-brand .brand-logo { width: 32px; height: 32px; }
.home-nav { display: flex; gap: 27px; align-items: center; }
.home-nav a, .home-footer a { color: #59627a; text-decoration: none; font-size: 13px; font-weight: 700; }
.home-nav a { display: inline-flex; align-items: center; gap: 8px; }
.home-nav a i { color: #7662d8; font-size: 12px; }
.home-nav a:hover, .home-footer a:hover { color: var(--purple); }
.language-switch { display: inline-flex; align-items: center; gap: 3px; padding: 4px; border: 1px solid var(--line); border-radius: 999px; background: #fff; }
.language-switch button { border: 0; border-radius: 999px; padding: 7px 12px; color: #626b80; background: transparent; font-size: 12px; font-weight: 800; cursor: pointer; }
.language-switch button.language-active { color: #fff; background: #6650d2; }
.hero { position: relative; overflow: hidden; min-height: 390px; margin-top: 25px; padding: 62px 58px; display: flex; align-items: center; justify-content: space-between; gap: 36px; border: 1px solid #e7e1fa; border-radius: 28px; background: radial-gradient(circle at 85% 35%, #ded5ff 0, transparent 32%), linear-gradient(120deg, #fff 0%, #f2efff 100%); }
.hero-copy { position: relative; z-index: 1; max-width: 650px; }
.eyebrow { margin: 0 0 15px; color: var(--purple); font-size: 11px; line-height: 1.6; font-weight: 900; letter-spacing: .13em; text-transform: uppercase; }
.hero h1 { max-width: 660px; margin: 0; color: #151b2d; font-size: clamp(42px, 6vw, 68px); letter-spacing: -.055em; line-height: 1.02; }
.site-home[dir="rtl"] .hero h1 { letter-spacing: 0; line-height: 1.45; font-size: clamp(34px, 5vw, 56px); }
.lead { max-width: 650px; margin: 22px 0 0; color: var(--muted); font-size: 17px; line-height: 1.9; }
.hero-actions { display: flex; flex-wrap: wrap; gap: 11px; margin-top: 27px; }
.button { min-height: 43px; display: inline-flex; justify-content: center; align-items: center; padding: 0 19px; border: 1px solid transparent; border-radius: 12px; text-decoration: none; font-weight: 800; font-size: 13px; cursor: pointer; }
.button-primary { color: #fff; background: linear-gradient(135deg, #7861e8, #5740c5); box-shadow: 0 8px 20px #6750d52e; }
.button-primary:hover { filter: brightness(1.06); }
.button i { margin-inline-start: 8px; font-size: 12px; }
.button-quiet i { margin-inline: 0 8px; }
.button-quiet { color: #5745b2; background: #fff; border-color: #e1dcf5; }
.version-note { display: flex; gap: 8px; align-items: center; margin: 22px 0 0; color: #8189a0; font-size: 11px; font-weight: 700; }
.status-dot { width: 7px; height: 7px; border-radius: 50%; background: #43ae84; box-shadow: 0 0 0 4px #43ae8418; }
.hero-art { position: relative; flex: 0 0 290px; height: 260px; display: grid; place-items: center; }
.orbit { position: absolute; width: 240px; height: 150px; border: 1px solid #a99bec88; border-radius: 50%; transform: rotate(-29deg); }
.orbit-two { width: 260px; height: 178px; transform: rotate(48deg); border-color: #b7a9f2aa; }
.hero-core { position: relative; z-index: 1; width: 116px; height: 116px; display: grid; place-items: center; }
.hero-core img { display: block; width: 108px; height: 108px; object-fit: contain; filter: drop-shadow(0 22px 22px #6248c633); }
.orbit-chip { position: absolute; z-index: 2; display: grid; place-items: center; width: 42px; height: 42px; border: 1px solid #e5defd; border-radius: 14px; color: #5a46bb; background: #fff; font-size: 11px; font-weight: 900; box-shadow: 0 8px 20px #40328a14; }
.chip-one { top: 18px; right: 47px; }.chip-two { bottom: 27px; left: 25px; }.chip-three { right: 5px; bottom: 45px; }
.content-section { padding: 78px 0 12px; scroll-margin-top: 24px; }
.section-heading { max-width: 660px; margin-bottom: 27px; }
.section-heading h2, .structure-copy h2, .interaction-panel h2 { margin: 0; color: #192137; font-size: clamp(27px, 3.5vw, 40px); letter-spacing: -.035em; line-height: 1.2; }
.site-home[dir="rtl"] .section-heading h2, .site-home[dir="rtl"] .structure-copy h2, .site-home[dir="rtl"] .interaction-panel h2 { letter-spacing: 0; line-height: 1.5; }
.section-heading > p:last-child, .structure-copy > p:last-child, .interaction-panel p { margin: 12px 0 0; color: var(--muted); line-height: 1.9; font-size: 14px; }
.feature-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 13px; }
.feature-card { min-height: 174px; padding: 23px; border: 1px solid #e8e5f0; border-radius: 17px; background: #fff; transition: transform .18s ease, box-shadow .18s ease; }
.feature-card:hover { transform: translateY(-3px); box-shadow: 0 13px 28px #33266e0c; }
.feature-icon, .step-number { width: 36px; height: 36px; display: inline-grid; place-items: center; border-radius: 11px; color: #7059d2; background: #f0edff; font-size: 15px; font-weight: 800; }
.step-number { width: 34px; height: 34px; border-radius: 10px; }
.feature-card h3, .guide-card h3, .production-guide h3 { margin: 13px 0 8px; font-size: 15px; }
.feature-card p, .production-guide p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.9; }
.quick-section { padding-top: 78px; }
.guide-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 13px; }
.guide-card { padding: 22px; border: 1px solid #e8e5f0; border-radius: 17px; background: #fff; }
.guide-card h3 { margin-top: 9px; }
pre { overflow-x: auto; margin: 14px 0 0; padding: 14px 16px; border: 1px solid #e9e5f5; border-radius: 11px; color: #eae7ff; background: #1c2033; text-align: left; font: 12px/1.8 ui-monospace, SFMono-Regular, Consolas, monospace; }
pre code { direction: ltr; unicode-bidi: plaintext; }
.production-guide { margin-top: 14px; padding: 23px 25px; display: flex; align-items: center; justify-content: space-between; gap: 25px; border-radius: 17px; background: #eeebfa; }
.production-guide h3 { margin: 0 0 7px; }.production-guide p { max-width: 520px; }
.production-guide pre { min-width: 290px; margin: 0; }
.structure-section { display: grid; grid-template-columns: 1fr 1fr; align-items: center; gap: 35px; }
.tree-code { width: 100%; margin: 0; }
.interaction-panel { margin-top: 78px; padding: 28px 31px; display: flex; align-items: center; justify-content: space-between; gap: 25px; border: 1px solid #e5e0f8; border-radius: 19px; background: linear-gradient(110deg, #fff, #f1edff); }
.interaction-panel > div { max-width: 700px; }.interaction-panel .eyebrow { margin-bottom: 9px; }
.counter-button { flex: 0 0 auto; }
.release-note { margin-top: 18px; padding: 20px 23px; display: flex; align-items: flex-start; gap: 13px; border: 1px solid #ede8d9; border-radius: 15px; background: #fffdf7; }
.release-mark { width: 23px; height: 23px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 50%; color: #805e1e; background: #f8edcf; font-size: 12px; }
.release-note h2 { margin: 1px 0 6px; font-size: 13px; }.release-note p { margin: 0; color: #746d5c; font-size: 12px; line-height: 1.9; }
.home-footer { min-height: 75px; margin-top: 30px; display: flex; align-items: center; justify-content: space-between; gap: 16px; border-top: 1px solid var(--line); color: #858da0; font-size: 11px; }
.footer-brand { color: #293149 !important; }.home-footer nav { display: flex; gap: 17px; }
.blog-page { min-height: 100vh; }
.blog-article { max-width: 900px; margin: 42px auto 0; overflow: hidden; border: 1px solid #e7e3f1; border-radius: 26px; background: #fff; box-shadow: 0 20px 60px #30245f0a; }
.blog-breadcrumb { display: flex; align-items: center; gap: 11px; padding: 22px 42px 0; color: #8a91a4; font-size: 12px; font-weight: 700; }
.blog-breadcrumb a { display: inline-flex; align-items: center; gap: 7px; color: #6854c9; text-decoration: none; }
.blog-breadcrumb i { font-size: 11px; }
.blog-breadcrumb .breadcrumb-separator { color: #b4aecb; font-size: 9px; }
.blog-article-header { padding: 38px 58px 35px; border-bottom: 1px solid #eeeaf6; background: radial-gradient(circle at 95% 0%, #eee9ff 0, transparent 38%), linear-gradient(135deg, #fff, #faf9ff); }
.blog-label-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.blog-category, .blog-slug { display: inline-flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid #e8e2fb; border-radius: 999px; color: #6853c7; background: #fff; font-size: 10px; font-weight: 900; letter-spacing: .07em; }
.blog-category i { font-size: 12px; }
.blog-slug { color: #81869a; border-color: #eceaf2; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; letter-spacing: 0; }
.blog-article-header h1 { margin: 25px 0 0; color: #1a2033; font-size: clamp(34px, 5vw, 54px); line-height: 1.25; letter-spacing: -.035em; }
.site-home[dir="rtl"] .blog-article-header h1 { letter-spacing: 0; line-height: 1.55; }
.blog-lead { max-width: 700px; margin: 14px 0 0; color: #69738a; font-size: 16px; line-height: 2; }
.blog-meta { display: flex; flex-wrap: wrap; gap: 18px; margin-top: 23px; color: #8990a2; font-size: 11px; font-weight: 700; }
.blog-meta span { display: inline-flex; align-items: center; gap: 7px; }
.blog-meta i { color: #7865d7; }
.blog-content { padding: 38px 58px 48px; }
.blog-intro { margin: 0 0 34px; color: #49536b; font-size: 16px; line-height: 2.15; }
.blog-content-section { margin-top: 31px; }
.blog-content-section h2 { display: flex; align-items: center; gap: 11px; margin: 0 0 12px; color: #222a40; font-size: 22px; line-height: 1.6; }
.blog-content-section h2 i { display: inline-grid; place-items: center; width: 34px; height: 34px; flex: 0 0 auto; border-radius: 10px; color: #7059d2; background: #f0edff; font-size: 14px; }
.blog-content-section p { margin: 0; color: #68728a; font-size: 14px; line-height: 2.1; }
.blog-content pre { margin-top: 18px; }
.blog-callout { display: flex; align-items: flex-start; gap: 14px; margin-top: 34px; padding: 20px 22px; border: 1px solid #e5defb; border-radius: 16px; color: #5f50b4; background: #f8f6ff; }
.blog-callout > i { margin-top: 3px; font-size: 18px; }
.blog-callout h3 { margin: 0 0 6px; color: #31285c; font-size: 14px; }
.blog-callout p { margin: 0; color: #6f6a86; font-size: 12px; line-height: 2; }
.blog-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 29px; }
.blog-page .home-footer { margin-top: 34px; }
.site-home[dir="rtl"] .blog-breadcrumb, .site-home[dir="rtl"] .blog-meta { letter-spacing: 0; }
.site-home[dir="rtl"] .blog-content-section h2 { line-height: 1.8; }
.about-page { min-height: 100vh; }.about-card { max-width: 760px; margin: 12vh auto; padding: 48px; border: 1px solid #e8e3f5; border-radius: 22px; background: #fff; box-shadow: 0 15px 45px #33266e0b; }.about-card h1 { margin: 0; font-size: clamp(38px, 6vw, 58px); }.about-card > p:not(.eyebrow) { color: var(--muted); line-height: 2; }.about-card .button { margin-top: 15px; }

@media (max-width: 850px) {
  .hero { padding: 45px 35px; }.hero-art { flex-basis: 210px; transform: scale(.85); margin-inline: -20px; }
  .feature-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 650px) {
  .shell { padding-inline: 19px; }.home-header { flex-wrap: wrap; gap: 12px; }.home-nav { order: 3; width: 100%; justify-content: center; gap: 20px; padding: 10px 0 3px; }.home-nav a { font-size: 12px; }
  .hero { min-height: auto; margin-top: 18px; padding: 37px 24px; }.hero-art { display: none; }.hero h1 { font-size: 43px; }.site-home[dir="rtl"] .hero h1 { font-size: 34px; }
  .content-section, .quick-section { padding-top: 58px; }.feature-grid, .guide-grid, .structure-section { grid-template-columns: 1fr; }.production-guide, .interaction-panel { align-items: stretch; flex-direction: column; }.production-guide pre { min-width: 0; }
  .home-footer { padding: 18px 0; flex-wrap: wrap; }.about-card { margin: 9vh auto; padding: 30px 23px; }
  .blog-article { margin-top: 24px; border-radius: 19px; }.blog-breadcrumb { padding: 19px 22px 0; }.blog-article-header { padding: 28px 23px; }.blog-article-header h1 { font-size: 34px; }.blog-lead { font-size: 14px; }.blog-content { padding: 27px 23px 32px; }.blog-intro { font-size: 14px; }.blog-content-section h2 { font-size: 19px; }
}`],
    ['.gitignore', 'node_modules/\n.axrnet/\ndist/\n.env\n.env.*\n!.env.example\n'],
    ['.env.example', 'HOST=127.0.0.1\nPORT=3000\nAXRNET_LANG=en\nPUBLIC_SITE_URL=http://127.0.0.1:3000\n# Optional database connection. Choose PostgreSQL or MySQL and install its driver.\n# DATABASE_URL=postgres://user:password@127.0.0.1:5432/app\n# MYSQL_URL=mysql://user:password@127.0.0.1:3306/app\n# Optional Redis connection.\n# REDIS_URL=redis://127.0.0.1:6379\n# Optional: set a unique secret with at least 32 random bytes before enabling Server Actions.\n# Generate with: node -e \"console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64url\'))\"\n# AXRNET_ACTION_SECRET=\n'],
    ['README.md', `# ${name}\n\nA Full-Stack TypeScript website built with AXRNET.\n\n## Quick start\n\n\`\`\`bash\nnpm install\nnpm run dev\n\`\`\`\n\nOpen http://127.0.0.1:3000.\n\n## Production build\n\n\`\`\`bash\nnpm run build\nnpm run start\n\`\`\`\n\n## Static export\n\n\`\`\`bash\nnpm run build\nnpm run prerender\n\`\`\`\n\n## Fonts and icons\n\nPlace your properly licensed IRANSansWeb.woff2 and IRANSansWeb_Bold.woff2 files in public/fonts/. Font Awesome Free is installed with the project and its icon fonts are bundled with the production assets.\n\n## Docker\n\n\`\`\`bash\ndocker compose up --build\n\`\`\`\n\nReview \`.env.example\` before deployment. Configure a database adapter explicitly; AXRNET never guesses credentials or connects to a database automatically.\n`],
    ['app/loading.tsx', `export default function Loading() { return <main aria-busy="true">Loading page…</main>; }\n`],
    ['app/not-found.tsx', `export default function NotFound() { return <main><h1>Page not found</h1><a href="/">Return home</a></main>; }\n`],
    ['app/error.tsx', `'use client';\nexport default function RouteError({ reset }: { error: Error; reset: () => void }) { return <main role="alert"><h1>Something went wrong</h1><button type="button" onClick={reset}>Try again</button></main>; }\n`],
    ['Dockerfile', `FROM node:22-bookworm-slim AS build\nWORKDIR /app\nCOPY package*.json ./\nRUN npm install\nCOPY . .\nRUN npm run build\nRUN npm prune --omit=dev\n\nFROM node:22-bookworm-slim AS runner\nENV NODE_ENV=production HOST=0.0.0.0 PORT=3000\nWORKDIR /app\nCOPY --from=build /app ./\nEXPOSE 3000\nCMD ["npm", "run", "start"]\n`],
    ['.dockerignore', 'node_modules\n.axrnet\ndist\n.git\n.env\n.env.*\n!.env.example\n'],
    ['compose.yaml', `services:\n  web:\n    build: .\n    restart: unless-stopped\n    env_file: .env\n    ports:\n      - "3000:3000"\n    environment:\n      HOST: 0.0.0.0\n      PORT: 3000\n`],
  ];

  await mkdir(target, { recursive: true });
  try {
    for (const [file, content] of files) await write(join(target, file), content);
    await mkdir(join(target, 'public'), { recursive: true });
    await copyFile(
      fileURLToPath(new URL('../assets/favicon.ico', import.meta.url)),
      join(target, 'public', 'favicon.ico'),
      constants.COPYFILE_EXCL
    );
  } catch (error) {
    throw new Error(`Could not finish creating ${target}. Remove the partial folder and retry.`, { cause: error });
  }
  console.log(`Created AXRNET website at ${target}\nNext: cd ${name} && npm install && npm run dev`);
}

async function runDev() {
  const [{ createAxrnetDevServer }, { createReactPageRenderer }, React, ReactDOMServer] = await Promise.all([
    import('@axrnet/vite'), import('@axrnet/react'), import('react'), import('react-dom/server'),
  ]);
  const renderPage = createReactPageRenderer({
    React,
    ReactDOMServer: { renderToString: ReactDOMServer.renderToString },
    clientEntry: '/src/entry-client.tsx',
    clientScripts: ['/@vite/client'],
    documentLanguage: process.env.AXRNET_LANG ?? 'en',
  });
  const actionSecret = process.env.AXRNET_ACTION_SECRET;
  if (actionSecret && Buffer.byteLength(actionSecret) < 32) throw new Error('AXRNET_ACTION_SECRET must contain at least 32 bytes.');
  const server = await createAxrnetDevServer({
    root: process.cwd(),
    renderPage,
    ...(actionSecret ? { serverActionsModule: 'src/server-actions.ts', serverActionSecret: actionSecret } : {}),
  });
  console.log(`AXRNET development server running at http://${server.address.host}:${server.address.port}`);
  console.log('Press Ctrl+C to stop.');
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

async function runBuild() {
  const { buildAxrnetApp } = await import('@axrnet/vite');
  const result = await buildAxrnetApp({ root: process.cwd(), version: '0.9.7' });
  console.log(`AXRNET production build complete.\nClient: ${result.clientOutDir}\nServer: ${result.serverOutDir}\nManifest: ${result.buildManifestPath}`);
}

async function runStart() {
  const entry = resolve(process.cwd(), '.axrnet/server/entry-server.js');
  try { await access(entry, constants.F_OK); }
  catch { throw new Error('Production build not found. Run "axrnet build" first.'); }

  // Install the IPC bridge before importing the production entry. This avoids
  // losing an early Windows shutdown message while the server module is starting.
  let productionEntryReady = false;
  let pendingShutdownSignal;
  const hasShutdownIpc = process.connected && typeof process.send === 'function';
  const forwardShutdownMessage = (message) => {
    if (!message || typeof message !== 'object' || message.type !== 'axrnet:shutdown') return;
    const signal = message.signal === 'SIGTERM' ? 'SIGTERM' : 'SIGINT';
    process.off('message', forwardShutdownMessage);
    if (hasShutdownIpc) {
      process.send({ type: 'axrnet:shutdown:accepted', signal }, (error) => {
        if (error) console.error('AXRNET shutdown acknowledgement failed:', error);
        if (process.connected) process.disconnect();
      });
    }
    if (productionEntryReady) process.emit(signal);
    else pendingShutdownSignal = signal;
  };
  if (hasShutdownIpc) process.on('message', forwardShutdownMessage);

  await import(pathToFileURL(entry).href);
  productionEntryReady = true;
  if (pendingShutdownSignal) process.emit(pendingShutdownSignal);
}

async function runPrerender() {
  const outputDirectory = resolve(process.argv[3] ?? 'dist');
  const [{ createServer }, { createAppManifest }, { scanAppDirectory }, { createReactPageRenderer }, { ViteAssets }, { generateStaticSite }, React, ReactDOMServer] = await Promise.all([
    import('vite'), import('@axrnet/app'), import('@axrnet/node-adapter'), import('@axrnet/react'), import('@axrnet/vite'), import('@axrnet/ssr/prerender'), import('react'), import('react-dom/server'),
  ]);
  const clientManifestPath = resolve('.axrnet/client/.vite/manifest.json');
  try { await access(clientManifestPath, constants.F_OK); }
  catch { throw new Error('Client build manifest not found. Run "axrnet build" before "axrnet prerender".'); }

  const viteServer = await createServer({ root: process.cwd(), appType: 'custom', server: { middlewareMode: true } });
  try {
    const files = await scanAppDirectory(resolve(process.cwd(), 'app'));
    const manifest = createAppManifest(files);
    const clientManifest = JSON.parse(await readFile(clientManifestPath, 'utf8'));
    const clientAssets = new ViteAssets(clientManifest).resolve('src/entry-client.tsx');
    const clientEntry = clientManifest['src/entry-client.tsx']?.file;
    if (!clientEntry) throw new Error('AXRNET client entry is missing from the Vite manifest.');
    const renderPage = createReactPageRenderer({
      React,
      ReactDOMServer: { renderToString: ReactDOMServer.renderToString },
      clientEntry: '/' + clientEntry,
      clientStyles: clientAssets.styles,
      clientPreloads: clientAssets.preloads,
      documentLanguage: process.env.AXRNET_LANG ?? 'en',
      cacheControl: 'public, max-age=31536000, immutable',
    });
    const result = await generateStaticSite({
      manifest,
      loadModule: async (file) => viteServer.ssrLoadModule('/' + file),
      renderPage,
      outputDirectory,
      baseUrl: process.env.AXRNET_BASE_URL ?? 'http://axrnet.local',
      strictDynamic: true,
    });
    const builtAssets = resolve('.axrnet/client/assets');
    try { await cp(builtAssets, resolve(outputDirectory, 'assets'), { recursive: true, force: true }); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    const publicDirectory = resolve('public');
    try { await cp(publicDirectory, outputDirectory, { recursive: true, force: true }); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    console.log(`AXRNET static generation complete.
Generated: ${result.generated.length}
Skipped: ${result.skipped.length}
Output: ${outputDirectory}`);
    for (const item of result.skipped) console.warn(`Skipped ${item.route}: ${item.reason}`);
  } finally {
    await viteServer.close();
  }
}

async function generate(kind, name) {
  if (!name || !/^[A-Za-z][A-Za-z0-9]*$/.test(name)) throw new Error(`Usage: axrnet make:${kind} <PascalCaseName>`);
  const lower = name.replace(/[A-Z]/g, (letter, index) => `${index ? '-' : ''}${letter.toLowerCase()}`);
  const migrationId = String(Date.now());
  const target = kind === 'controller' ? `src/controllers/${lower}.controller.ts` : kind === 'middleware' ? `src/middleware/${lower}.middleware.ts` : `src/migrations/${migrationId}-${lower}.ts`;
  const content = kind === 'controller'
    ? `export class ${name}Controller {\n  public index() { return Response.json({ message: '${name}Controller' }); }\n}\n`
    : kind === 'middleware'
      ? `export async function ${name[0].toLowerCase()}${name.slice(1)}Middleware(_request: Request, next: () => Promise<Response>) {\n  return next();\n}\n`
      : `export const migration = {\n  id: '${migrationId}',\n  name: '${name}',\n  async up(db: { query(sql: string, params?: unknown[]): Promise<unknown> }) { await db.query('SELECT 1'); },\n  async down(db: { query(sql: string, params?: unknown[]): Promise<unknown> }) { await db.query('SELECT 1'); },\n};\n`;
  const absolute = resolve(process.cwd(), target);
  await write(absolute, content);
  console.log(`Created ${target}`);
}

try {
  if (['dev', 'build', 'prerender', 'start'].includes(command)) await loadProjectEnvironment();
  if (command === 'create') await createProject(args[0]);
  else if (command === 'dev') await runDev();
  else if (command === 'build') await runBuild();
  else if (command === 'prerender') await runPrerender();
  else if (command === 'start') await runStart();
  else if (command === 'make:controller') await generate('controller', args[0]);
  else if (command === 'make:middleware') await generate('middleware', args[0]);
  else if (command === 'make:migration') await generate('migration', args[0]);
  else {
    console.log('AXRNET CLI v0.9.7\n\nCommands:\n  axrnet create <name>\n  axrnet dev\n  axrnet build\n  axrnet prerender [output-directory]\n  axrnet start\n  axrnet make:controller <Name>\n  axrnet make:middleware <Name>\n  axrnet make:migration <Name>');
    if (command && command !== '--help' && command !== '-h') process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  if (process.env.AXRNET_DEBUG && error instanceof Error) console.error(error.stack);
  if (error?.cause && process.env.AXRNET_DEBUG) console.error('Caused by:', error.cause);
  process.exitCode = 1;
}
