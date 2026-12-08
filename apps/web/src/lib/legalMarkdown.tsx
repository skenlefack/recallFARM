import { Fragment, type ReactNode } from 'react';

/**
 * Rendu minimal du Markdown des textes juridiques (docs/legal) : titres, paragraphes, listes, tableaux, filet, gras, italique,
 * code en ligne. Tout est rendu en noeuds React (texte echappe) : aucun HTML du Markdown n'est jamais injecte, aucun lien actif.
 */
export interface Heading {
  id: string;
  text: string;
  level: 1 | 2 | 3;
}

interface ListItem {
  text: string;
  sub: { text: string }[];
}

type Block =
  | { t: 'h'; level: 1 | 2 | 3; text: string; id: string }
  | { t: 'p'; text: string }
  | { t: 'hr' }
  | { t: 'ul' | 'ol'; items: ListItem[] }
  | { t: 'table'; head: string[]; rows: string[][] };

const slug = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'section';

const START = /^(#{1,3}\s|---+\s*$|\s*[-*]\s|\s*\d+\.\s|\|)/;

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());
}

export function parseBlocks(md: string): { blocks: Block[]; headings: Heading[] } {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  const headings: Heading[] = [];
  const used = new Set<string>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const text = h[2].trim();
      let id = slug(text);
      for (let n = 2; used.has(id); n++) id = `${slug(text)}-${n}`;
      used.add(id);
      const level = h[1].length as 1 | 2 | 3;
      blocks.push({ t: 'h', level, text, id });
      headings.push({ id, text, level });
      i++;
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }
    if (/^\|/.test(line) && /^\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    const li = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (li) {
      const ordered = /\d/.test(li[1]);
      const items: ListItem[] = [];
      // dernier element ecrit (item ou sous-item) : les lignes de suite s'y ajoutent
      let last: { text: string } | null = null;
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (!m || (m[1].length < 2 && /\d/.test(m[2]) !== ordered)) break;
        if (m[1].length >= 2 && items.length > 0) {
          const sub = { text: m[3] };
          items[items.length - 1].sub.push(sub);
          last = sub;
        } else {
          const it: ListItem = { text: m[3], sub: [] };
          items.push(it);
          last = it;
        }
        i++;
        // lignes de suite du meme item : indentees ou collees, jusqu'a une ligne vide ou un nouvel element
        while (i < lines.length && lines[i].trim() && !/^\s*([-*]|\d+\.)\s+/.test(lines[i]) && !/^(#{1,3}\s|---+\s*$)/.test(lines[i])) last.text += ' ' + lines[i++].trim();
      }
      blocks.push({ t: ordered ? 'ol' : 'ul', items });
      continue;
    }
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !START.test(lines[i])) para.push(lines[i++].trim());
    blocks.push({ t: 'p', text: para.join(' ') });
  }
  return { blocks, headings };
}

/** Texte sans marqueurs Markdown (gras, italique, code) : sommaire, titres de page. */
export function plainInline(s: string): string {
  return s.replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*\s][^*]*)\*/g, '$1');
}

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/;

function inline(text: string, key = 'i'): ReactNode {
  return text.split(INLINE).map((part, n) => {
    const k = `${key}-${n}`;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={k}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={k}>{inline(part.slice(2, -2), k)}</strong>;
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={k}>{inline(part.slice(1, -1), k)}</em>;
    return <Fragment key={k}>{part}</Fragment>;
  });
}

/** Rend les blocs. Le premier titre de niveau 1 est omis (la page le porte), les `##` deviennent des h2, les `###` des h3. */
export function renderBlocks(blocks: Block[]): ReactNode {
  return blocks.map((b, n) => {
    const k = `b${n}`;
    switch (b.t) {
      case 'h':
        if (b.level === 1) return null;
        return b.level === 2 ? (
          <h2 key={k} id={b.id}>
            {inline(b.text, k)}
          </h2>
        ) : (
          <h3 key={k} id={b.id}>
            {inline(b.text, k)}
          </h3>
        );
      case 'hr':
        return null;
      case 'p':
        return <p key={k}>{inline(b.text, k)}</p>;
      case 'ul':
      case 'ol': {
        const L = b.t;
        return (
          <L key={k}>
            {b.items.map((it, j) => (
              <li key={`${k}-${j}`}>
                {inline(it.text, `${k}-${j}`)}
                {it.sub.length > 0 && (
                  <ul>
                    {it.sub.map((x, m) => (
                      <li key={m}>{inline(x.text, `${k}-${j}-${m}`)}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </L>
        );
      }
      case 'table':
        return (
          <div key={k} className="legal-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} scope="col">
                      {inline(c, `${k}h${j}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j}>
                    {r.map((c, m) => (
                      <td key={m}>{inline(c, `${k}-${j}-${m}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}
