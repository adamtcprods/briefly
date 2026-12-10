import { BookOpen } from 'lucide-react';

export function Brand() {
  return <div className="brand"><span className="brand-icon"><BookOpen size={20} strokeWidth={1.7}/></span>Briefly</div>;
}

/** Three overlapping pocket notebooks; decorative in both entry states. */
export function NotebookPlate() {
  return <svg className="notebook-plate" viewBox="0 0 300 180" fill="none" aria-hidden="true">
    <g transform="rotate(-17 112 94)">
      <rect x="48" y="26" width="110" height="136" rx="11" fill="var(--surface)" stroke="var(--input-line)"/>
      <path d="M61 27v134m10-108h61m-61 10h46" stroke="var(--line)"/>
    </g>
    <g transform="rotate(-4 146 93)">
      <rect x="88" y="20" width="112" height="140" rx="11" fill="var(--paper)" stroke="var(--input-line)"/>
      <path d="M101 21v138" stroke="var(--input-line)"/>
    </g>
    <g transform="rotate(10 184 92)">
      <rect x="129" y="16" width="111" height="142" rx="11" fill="var(--cover)"/>
      <path d="M143 17v140" stroke="white" opacity=".22"/>
      <g stroke="#f4f4f4" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M173 48q6-2 12 2q6-4 12-2v16q-6-2-12 2q-6-4-12-2zm12 2v16"/>
        <path d="M159 127h39m-39 6h23" opacity=".65"/>
      </g>
    </g>
  </svg>;
}
