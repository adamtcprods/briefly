import { memo, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Element, Root, RootContent, Text } from 'hast';
import type { Source } from '@/lib/citations';

type Props = {
  content: string;
  citations: Source[];
  sourceNames?: ReadonlyMap<string, string>;
  onCitation: (source: Source) => void;
};

// Work on parsed prose so citations don't split Markdown blocks or become buttons in code or links.
function rehypeCitations(sources: ReadonlyMap<string, Source>) {
  function replaceMarkers<T extends RootContent>(children: T[]): (T | Element | Text)[] {
    return children.flatMap((child): (T | Element | Text)[] => {
      if (child.type === 'element' && !['a', 'code', 'pre'].includes(child.tagName)) {
        child.children = replaceMarkers(child.children);
      }
      if (child.type !== 'text' || !child.value.includes('[[')) return [child];

      return child.value.split(/\[\[(S\d+)\]\]/g).flatMap((part, index): (Element | Text)[] => {
        if (index % 2 === 0) return part ? [{ type: 'text', value: part }] : [];
        return sources.has(part)
          ? [{ type: 'element', tagName: 'button', properties: { dataCitationId: part }, children: [] }]
          : [{ type: 'text', value: `[[${part}]]` }];
      });
    });
  }

  return (tree: Root) => {
    if (sources.size) tree.children = replaceMarkers(tree.children);
  };
}

export default memo(function ChatAnswer({ content, citations, sourceNames, onCitation }: Props) {
  const sources = useMemo(() => new Map(citations.map(source => [source.id, source])), [citations]);
  const rehypePlugins = useMemo(() => [[rehypeCitations, sources] as [typeof rehypeCitations, ReadonlyMap<string, Source>]], [sources]);
  const components = useMemo(() => ({
    button: ({ node }: { node?: Element }) => {
      const id = node?.properties.dataCitationId;
      const source = typeof id === 'string' ? sources.get(id) : undefined;
      if (!source) return null;

      const filename = sourceNames?.get(source.documentId) ?? source.filename;
      const label = `[${source.id.slice(1)}, p. ${source.page}]`;
      const description = `${filename}, page ${source.page}`;
      return <button type="button" className="citation" title={description} aria-label={`${label} ${description}`}
        onClick={() => onCitation(filename === source.filename ? source : { ...source, filename })}>
        {label}
      </button>;
    },
    a: ({ href, children }: { href?: string; children?: React.ReactNode }) => href && /^https?:\/\//i.test(href)
      ? <a href={href} target="_blank" rel="noreferrer">{children}</a>
      : children,
    img: ({ alt }: { alt?: string }) => alt,
  }), [sources, sourceNames, onCitation]);

  if (!content) return null;

  return <div className="answer-markdown">
    <ReactMarkdown skipHtml rehypePlugins={rehypePlugins} components={components}>{content}</ReactMarkdown>
  </div>;
});
