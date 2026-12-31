/**
 * The published design review.
 *
 * One self-contained HTML file, because the review host serves each object behind
 * its own signed URL and a multi-file site would lose its assets on the way. The
 * page is built from the *same* story files Storybook and the design check use —
 * `composeStories` applies the real decorators and args — so there is no second
 * copy of the design to drift from the first.
 */

import { composeStories, setProjectAnnotations } from '@storybook/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import previewAnnotations from '../.storybook/preview';
import '../src/app/globals.css';

/**
 * The React renderer rather than the Next.js framework package: no component here
 * touches a Next.js runtime API, and the framework's preview expects a test
 * runner's router mocks to exist before the first render.
 */
setProjectAnnotations([previewAnnotations]);

type StoryModule = Record<string, unknown> & {
  default?: { title?: string; parameters?: { review?: { order?: string[] } } };
};

const modules = import.meta.glob<StoryModule>('../src/**/*.stories.tsx', { eager: true });

type Entry = { title: string; stories: { name: string; Story: React.ComponentType }[] };

/** Scenes first: the storyboard is what the review is about. */
const ORDER = [
  /* SUP-1377 first: the operator console is what this review is about. The
     product surface of SUP-1309 is below it, unchanged, so the two can be
     compared — the console these frames grow out of is the console a reader
     already knows. */
  'Operator console/',
  'Session Room/',
  'Console/',
  'Receipts/',
  'Room/',
  'Board/',
  'Handshake/',
  'Nodes/',
  'Perimeter/',
  'PSI/',
  'Passport/',
  'Result/',
  'Verify/',
  'Header/',
  'Primitives/',
  'Foundations/',
];

const entries: Entry[] = (Object.values(modules) as StoryModule[])
  .map((module) => {
    const title = module.default?.title ?? 'Untitled';
    const composed = composeStories(module as never) as Record<string, React.ComponentType & { storyName?: string }>;
    /* An ES module namespace lists its exports alphabetically, which is not the
       order the stories were written in. Where the reading order matters — the
       five storyboard scenes above everything else — the meta says so in
       `parameters.review.order`; everything else stays alphabetical. */
    const preferred: string[] = module.default?.parameters?.review?.order ?? [];
    const exported = Object.keys(module).filter((key) => key !== 'default' && key in composed);
    const declared = [
      ...preferred.filter((name: string) => exported.includes(name)),
      ...exported.filter((name: string) => !preferred.includes(name)),
    ];
    return {
      title,
      stories: declared.map((name) => ({
        name: humanise(name),
        Story: composed[name] as React.ComponentType,
      })),
    };
  })
  .sort((a, b) => {
    const rank = (t: string) => {
      const index = ORDER.findIndex((prefix) => t.startsWith(prefix));
      return index === -1 ? ORDER.length : index;
    };
    return rank(a.title) - rank(b.title) || a.title.localeCompare(b.title);
  });

/** `Scene3ThreeLabs` → `Scene 3 — Three Labs`. The export name is the label. */
function humanise(name: string) {
  return name.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([0-9])([A-Z])/g, '$1 \u2014 $2');
}

function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function Review() {
  return (
    <div className="min-h-dvh bg-neutral-100 text-neutral-900">
      <header className="border-b border-neutral-300 bg-white px-6 py-8">
        <p className="text-xs font-medium uppercase tracking-widest text-neutral-500">
          SUP-1377 · design review, hi-fi
        </p>
        <h1 className="mt-1 text-3xl font-semibold">Cohort Agent — the operator console</h1>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed text-neutral-700">
          Every component and every state, each rendered twice: light above, dark below. The{' '}
          <strong>Operator console</strong> section is the hi-fi design under review — the Overview with the standards
          table, sign-in, the boundary from draft to signed, peers, sessions, data sources and organization settings, at
          1920×1080 and at 1440×900. Everything below it is the product surface as it ships today, unchanged, so the two
          can be compared. All values are fixtures — no patient data, no real digests, no keys, no real names.
        </p>
        <nav className="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-sm">
          {entries.map((entry) => (
            <a key={entry.title} href={`#${slug(entry.title)}`} className="text-blue-700 underline underline-offset-2">
              {entry.title}
            </a>
          ))}
        </nav>
      </header>

      <main className="flex flex-col gap-12 px-6 py-10">
        {entries.map((entry) => (
          <section key={entry.title} id={slug(entry.title)} className="flex flex-col gap-6">
            <h2 className="text-xl font-semibold text-neutral-900">{entry.title}</h2>
            {entry.stories.map(({ name, Story }) => (
              <article key={name} className="flex flex-col gap-2">
                <h3 className="text-sm font-medium text-neutral-600">{name}</h3>
                <div className="overflow-auto rounded-lg border border-neutral-300 bg-white">
                  <Story />
                </div>
              </article>
            ))}
          </section>
        ))}
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('review page is missing its #root element');

createRoot(root).render(
  <StrictMode>
    <Review />
  </StrictMode>,
);
