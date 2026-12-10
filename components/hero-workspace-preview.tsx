'use client';

import { useState } from 'react';
import { BookOpen, FileText, FileVideo, ScanText } from 'lucide-react';
import styles from './hero-page.module.css';

type SpecimenSource = {
  id: 'S1' | 'S2' | 'S3';
  chipLabel: string;
  tabLabel: string;
  filename: string;
  location: string;
  kind: 'pdf' | 'ocr' | 'media';
  extractionNote: string;
  excerpt: string;
};

const SOURCES: SpecimenSource[] = [
  {
    id: 'S1',
    chipLabel: '[1, p. 14]',
    tabLabel: 'field-notes.pdf · p. 14',
    filename: 'urban-watershed-field-notes.pdf',
    location: 'Page 14 of 42',
    kind: 'pdf',
    extractionNote: 'Native PDF text · Hybrid match',
    excerpt:
      'Permeable detention basins along the lower culvert reduced peak storm runoff by 38% across three autumn gauges compared with the 2021 baseline.',
  },
  {
    id: 'S2',
    chipLabel: '[2, p. 3]',
    tabLabel: '1988-survey-scan.pdf · p. 3',
    filename: '1988-hydrology-survey-scan.pdf',
    location: 'Page 3 of 18',
    kind: 'ocr',
    extractionNote: 'Local OCR · Page image kept private',
    excerpt:
      'Table II (Scanned Ledger): East retention weir crest elevation recorded at 14.2 m above datum; silt clearing scheduled prior to November rains.',
  },
  {
    id: 'S3',
    chipLabel: '[3, 01:42]',
    tabLabel: 'site-walkthrough.mp4 · 01:42',
    filename: 'site-walkthrough-interview.mp4',
    location: '01:42 – 01:52',
    kind: 'media',
    extractionNote: '10s media segment · Semantic match',
    excerpt:
      'Sampled frame & soundtrack segment: engineer points to the northern spillway grate and notes gravel buildup after heavy spring inflow.',
  },
];

function SourceIcon({ kind }: { kind: SpecimenSource['kind'] }) {
  if (kind === 'media') return <FileVideo size={15} aria-hidden="true"/>;
  if (kind === 'ocr') return <ScanText size={15} aria-hidden="true"/>;
  return <FileText size={15} aria-hidden="true"/>;
}

export default function HeroWorkspacePreview() {
  const [selectedId, setSelectedId] = useState<SpecimenSource['id']>('S1');
  const active = SOURCES.find(source => source.id === selectedId) ?? SOURCES[0];

  function renderChip(id: SpecimenSource['id']) {
    const source = SOURCES.find(item => item.id === id);
    if (!source) return null;
    return (
      <button
        type="button"
        className={styles.citationButton}
        aria-pressed={selectedId === source.id}
        aria-label={`Inspect citation ${source.chipLabel} from ${source.filename}`}
        onClick={() => setSelectedId(source.id)}
      >
        {source.chipLabel}
      </button>
    );
  }

  return (
    <div className={styles.specimenFrame}>
      <div className={styles.specimenShell} aria-label="Interactive example of a Briefly notebook">
        <div className={styles.specimenTopbar}>
          <div className={styles.specimenNotebook}>
            <BookOpen size={15} aria-hidden="true"/>
            <span>Watershed Restoration Study</span>
          </div>
          <span className={styles.specimenBadge}>3 sources</span>
        </div>

        <div className={styles.specimenBody}>
          <div className={styles.specimenQuestion}>
            How did the retention basins perform, and what did the 1988 survey and site walkthrough note?
          </div>

          <div className={styles.specimenAnswer}>
            <p>
              Peak runoff dropped by <strong>38%</strong> along the lower culvert after permeable detention basins were installed {renderChip('S1')}.
              Historical records set the east weir crest at 14.2&nbsp;m with pre-winter silt clearing {renderChip('S2')}, while the walkthrough flagged gravel accumulation at the northern spillway {renderChip('S3')}.
            </p>
          </div>

          <div className={styles.inspector} aria-live="polite">
            <div className={styles.inspectorHeader}>
              <div className={styles.inspectorSource}>
                <SourceIcon kind={active.kind}/>
                <span>{active.filename}</span>
              </div>
              <span className={styles.inspectorLocation}>{active.location}</span>
            </div>

            <div className={styles.inspectorQuote}>
              <p className={styles.inspectorText}>{active.excerpt}</p>
              <div className={styles.inspectorMeta}>
                <span>{active.extractionNote}</span>
                <span>Click any citation to inspect</span>
              </div>
            </div>

            <div className={styles.inspectorTabs} role="tablist" aria-label="Cited notebook sources">
              {SOURCES.map(source => (
                <button
                  key={source.id}
                  type="button"
                  role="tab"
                  aria-selected={selectedId === source.id}
                  className={styles.inspectorTab}
                  onClick={() => setSelectedId(source.id)}
                >
                  <SourceIcon kind={source.kind}/>
                  <span>{source.tabLabel}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
