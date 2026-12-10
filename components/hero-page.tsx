import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  FileAudio,
  FileImage,
  FileText,
  Lock,
  ScanText,
  Search,
} from 'lucide-react';
import { Brand, NotebookPlate } from './brand';
import HeroWorkspacePreview from './hero-workspace-preview';
import ThemeToggle from './theme-toggle';
import styles from './hero-page.module.css';

const WORKFLOW_STEPS = [
  {
    number: '01 / Collect',
    title: 'Gather sources into private notebooks',
    description:
      'Upload PDFs alongside images, audio, and video into a private storage bucket scoped by user authentication and row-level security.',
  },
  {
    number: '02 / Extract & Index',
    title: 'Parse text natively, OCR scanned pages locally',
    description:
      'Digital PDF pages index right away. Scanned pages with sparse text run through a local OCR worker so page images never leave your setup.',
  },
  {
    number: '03 / Verify',
    title: 'Ask questions and trace every claim',
    description:
      'Follow inline page citations directly into the built-in PDF viewer, or jump to matching conversation messages and media timestamps.',
  },
];

const CAPABILITIES = [
  {
    icon: BookOpen,
    title: 'Clickable page citations',
    description:
      'Answers cite the exact source and page number. Select any citation chip to open the document viewer straight to that page.',
  },
  {
    icon: ScanText,
    title: 'Local OCR for scanned PDFs',
    description:
      'Pages with fewer than 40 alphanumeric characters are routed to your local llama.cpp OCR server, keeping raw page scans off external APIs.',
  },
  {
    icon: Search,
    title: 'Keyword & multimodal search',
    description:
      'Search filenames, extracted PDF text, and past conversations—or enable local semantic search across PDFs, images, audio, and video.',
  },
  {
    icon: FileText,
    title: 'Automatic notebook overviews',
    description:
      'Once extraction finishes, Briefly builds a unified overview across ready sources with clear status tracking and per-source retries.',
  },
];

const SPECIFICATIONS = [
  {
    label: 'Supported source types',
    detail: 'Documents, images, audio, and video clips',
    value: 'PDF · PNG/JPG · WAV/MP3 · MP4',
  },
  {
    label: 'Source limits',
    detail: 'Default per-file upload and media duration caps',
    value: '25 MiB · 500 pages · 120 s',
  },
  {
    label: 'Local OCR & embeddings',
    detail: 'Optional local llama.cpp workers on ports 8081 & 8082',
    value: '768-dim local vectors',
  },
  {
    label: 'Access control',
    detail: 'Private Supabase Storage bucket with Postgres RLS',
    value: 'Authenticated per user',
  },
];

export default function HeroPage() {
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <Link href="/" className={styles.brandLink} aria-label="Briefly home">
          <Brand/>
        </Link>

        <nav className={styles.nav} aria-label="Primary">
          <a href="#workflow" className={styles.navLink}>How it works</a>
          <a href="#capabilities" className={styles.navLink}>Capabilities</a>
          <a href="#privacy" className={styles.navLink}>Architecture</a>
        </nav>

        <div className={styles.headerActions}>
          <ThemeToggle/>
          <Link href="/login" className="outline button-small">Sign in</Link>
          <Link href="/login?mode=signup" className="primary button-small">Get started</Link>
        </div>
      </header>

      <main className={styles.main}>
        <section className={styles.hero} aria-labelledby="hero-heading">
          <div className={styles.heroCopy}>
            <p className="eyebrow">Source-grounded research workspace</p>
            <h1 id="hero-heading" className={styles.heroTitle}>
              Read with clarity. Trace every answer.
            </h1>
            <p className={styles.heroLead}>
              A quieter place to work with your sources. Keep PDFs, scanned documents, images, audio, and video in private notebooks—and jump from every answer back to the exact page.
            </p>
            <div className={styles.ctaRow}>
              <Link href="/login?mode=signup" className="primary">
                Start a notebook
                <ArrowRight size={16} aria-hidden="true"/>
              </Link>
              <Link href="/login" className="outline">
                Sign in to workspace
              </Link>
            </div>
            <ul className={styles.proofList} aria-label="Core guarantees">
              <li className={styles.proofItem}>
                <Lock size={14} aria-hidden="true"/>
                <span>Private Supabase storage</span>
              </li>
              <li className={styles.proofItem}>
                <ScanText size={14} aria-hidden="true"/>
                <span>Local OCR for scans</span>
              </li>
              <li className={styles.proofItem}>
                <FileImage size={14} aria-hidden="true"/>
                <FileAudio size={14} aria-hidden="true"/>
                <span>Multimodal search ready</span>
              </li>
            </ul>
          </div>

          <HeroWorkspacePreview/>
        </section>

        <section id="workflow" className={styles.section} aria-labelledby="workflow-heading">
          <div className={styles.sectionHeader}>
            <p className="eyebrow">How it works</p>
            <h2 id="workflow-heading" className={styles.sectionTitle}>
              Built around the source, not around prompts.
            </h2>
            <p className={styles.sectionLead}>
              Every notebook keeps your original documents, extracted text, and conversation history side by side so nothing gets detached from its evidence.
            </p>
          </div>

          <div className={styles.workflowGrid}>
            {WORKFLOW_STEPS.map(step => (
              <article key={step.number} className={styles.stepCard}>
                <span className={styles.stepNumber}>{step.number}</span>
                <h3>{step.title}</h3>
                <p>{step.description}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="capabilities" className={styles.section} aria-labelledby="capabilities-heading">
          <div className={styles.sectionHeader}>
            <p className="eyebrow">Capabilities</p>
            <h2 id="capabilities-heading" className={styles.sectionTitle}>
              Focused tools for dense reading and media archives.
            </h2>
          </div>

          <div className={styles.capabilitiesGrid}>
            {CAPABILITIES.map(item => {
              const Icon = item.icon;
              return (
                <article key={item.title} className={styles.capabilityCard}>
                  <div className={styles.capabilityHead}>
                    <span className="icon-tile" aria-hidden="true">
                      <Icon size={20} strokeWidth={1.7}/>
                    </span>
                    <h3>{item.title}</h3>
                  </div>
                  <p>{item.description}</p>
                </article>
              );
            })}
          </div>
        </section>

        <section id="privacy" className={styles.spread} aria-labelledby="privacy-heading">
          <div className={styles.spreadPanel}>
            <p className="eyebrow">Local-first boundaries</p>
            <h2 id="privacy-heading">
              Scanned pages and local vectors stay under your control.
            </h2>
            <p>
              Briefly separates document storage and OCR from answer generation. Scanned PDF pages are read locally by your worker, and optional semantic indexing runs against your private embedding server.
            </p>
            <div className={styles.plateWrap}>
              <NotebookPlate/>
            </div>
          </div>

          <dl className={styles.specList} aria-label="Workspace specifications">
            {SPECIFICATIONS.map(spec => (
              <div key={spec.label} className={styles.specRow}>
                <div>
                  <dt className={styles.specLabel}>{spec.label}</dt>
                  <dd className={styles.specDetail}>{spec.detail}</dd>
                </div>
                <dd className={styles.specValue}>{spec.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className={styles.closing} aria-labelledby="closing-heading">
          <div className={styles.closingCopy}>
            <h2 id="closing-heading">Ready to open your first notebook?</h2>
            <p>Create an account or sign in to organize sources, run search, and cite every answer.</p>
          </div>
          <div className={styles.ctaRow}>
            <Link href="/login?mode=signup" className="primary">
              Create account
              <ArrowRight size={16} aria-hidden="true"/>
            </Link>
            <Link href="/login" className="outline">
              Sign in
            </Link>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <Brand/>
        <div className={styles.footerLinks}>
          <a href="#workflow">How it works</a>
          <a href="#capabilities">Capabilities</a>
          <a href="#privacy">Architecture</a>
          <Link href="/login">Sign in</Link>
          <Link href="/login?mode=signup">Create account</Link>
        </div>
      </footer>
    </div>
  );
}
