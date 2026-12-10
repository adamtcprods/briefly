import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ChatAnswer from './chat-answer';

const source = { id: 'S1', documentId: 'loops', filename: 'Python.pdf', page: 125 };

function render(content: string, { citations = [source], sourceNames }: {
  citations?: typeof source[]; sourceNames?: ReadonlyMap<string, string>;
} = {}) {
  return renderToStaticMarkup(createElement(ChatAnswer, { content, citations, sourceNames, onCitation: () => {} }));
}

describe('chat answer Markdown', () => {
  test('renders formatting and keeps citations inside their Markdown blocks', () => {
    const html = render([
      '### While loop',
      '',
      'Use **a loop [[S1]]** to repeat work.',
      '',
      '1. Check the condition.',
      '2. Run the body [[S1]].',
      '',
      '```python',
      'while ready:',
      '    run()',
      '```',
    ].join('\n'));
    const citation = '<button type="button" class="citation" title="Python.pdf, page 125" aria-label="[1, p. 125] Python.pdf, page 125">[1, p. 125]</button>';

    expect(html).toContain('<h3>While loop</h3>');
    expect(html).toContain(`<strong>a loop ${citation}</strong>`);
    expect(html).toContain('<ol>');
    expect(html).toContain(`<li>Run the body ${citation}.</li>`);
    expect(html).toContain('<pre><code class="language-python">while ready:\n    run()\n</code></pre>');
  });

  test('uses stored passage numbers and the current filename, with a historical fallback', () => {
    const html = render('Compare [[S12]] with [[S1]]. See [[S12]] again.', {
      citations: [source, { id: 'S12', documentId: 'arrays', filename: 'Arrays.pdf', page: 40 }],
      sourceNames: new Map([['arrays', 'Arrays – Revised Notes.pdf']]),
    });

    expect(html.match(/>\[12, p\. 40\]<\/button>/g)).toHaveLength(2);
    expect(html).toContain('title="Arrays – Revised Notes.pdf, page 40" aria-label="[12, p. 40] Arrays – Revised Notes.pdf, page 40"');
    expect(html).toContain('title="Python.pdf, page 125" aria-label="[1, p. 125] Python.pdf, page 125">[1, p. 125]</button>');
    expect(html).not.toContain('Arrays.pdf');
  });

  test('leaves markers literal in code and links, or when no source matches', () => {
    const html = render('`[[S1]]` [See [[S1]]](https://example.test) [[S2]]\n\n```\n[[S1]]\n```');

    expect(html).toContain('<code>[[S1]]</code>');
    expect(html).toContain('>See [[S1]]</a>');
    expect(html).toContain('[[S2]]');
    expect(html).toContain('<pre><code>[[S1]]\n</code></pre>');
    expect(html).not.toContain('<button');
  });

  test('renders partial Markdown as answers stream in', () => {
    expect(render('```python\nwhile ready:\n    ru')).toContain('<code class="language-python">while ready:\n    ru\n</code>');
    expect(render('Source [[S')).toContain('<p>Source [[S</p>');
    expect(render('Source [[S1]]')).toContain('class="citation"');
  });

  test('does not load images, render raw HTML, or make unsafe URLs clickable', () => {
    const html = render('<button>Raw HTML</button> ![Diagram](https://example.test/pixel) [unsafe](javascript:unsafe)');

    expect(html).toContain('Diagram unsafe');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href=');
  });
});
