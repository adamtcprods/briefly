import { describe, expect, it } from 'bun:test';
import { CitationFilter } from './citations';
describe('citation filter', () => {
  it('validates markers across streaming boundaries', () => {
    const f = new CitationFilter([{id:'S1',documentId:'d',filename:'a.pdf',page:2}]);
    expect(f.push('Fact [')).toBe('Fact ');
    expect(f.push('[S1]] and [[S99]]')).toBe('[[S1]] and ');
    expect([...f.used]).toEqual(['S1']);
  });
  it('drops incomplete citations at end', () => {
    const f = new CitationFilter([]);
    expect(f.push('A [[bad')).toBe('A ');
    expect(f.push('', true)).toBe('');
  });
  it('preserves literal brackets and long prose without dropping text', () => {
    const f = new CitationFilter([{ id: 'S1', documentId: 'd', filename: 'a.pdf', page: 1 }]);
    expect(f.push('Use a[[0] and see [[S1]].') + f.push('', true)).toBe('Use a[[0] and see [[S1]].');
    expect([...f.used]).toEqual(['S1']);

    const body = 'x'.repeat(90);
    const g = new CitationFilter([]);
    expect(g.push(`Prefix [[${body}`) + g.push('', true)).toBe(`Prefix [[${body}`);
  });
});
