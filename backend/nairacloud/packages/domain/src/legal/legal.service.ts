import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'fs';
import { join } from 'path';

export interface LegalDocument {
  type: string;
  version: string;
  lastUpdated: string;
  content: string;
  contentHtml?: string;
}

@Injectable()
export class LegalService {
  private readonly documentsPath: string;
  private readonly currentVersions: Record<string, string> = {
    terms: '1.0.0',
    privacy: '1.0.0',
    cookies: '1.0.0',
    'acceptable-use': '1.0.0',
    dpa: '1.0.0',
  };

  constructor(private readonly config: ConfigService) {
    this.documentsPath = config.get('LEGAL_DOCS_PATH') || join(process.cwd(), 'legal-docs');
  }

  async getDocument(type: string, version?: string): Promise<LegalDocument> {
    const validTypes = ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'];
    if (!validTypes.includes(type)) {
      throw new Error(`Invalid document type: ${type}`);
    }

    const docVersion = version || this.currentVersions[type];
    const fileName = `${type}-v${docVersion}.md`;
    const filePath = join(this.documentsPath, fileName);

    let content: string;
    try {
      content = readFileSync(filePath, 'utf-8');
    } catch {
      content = this.getDefaultDocument(type);
    }

    return {
      type,
      version: docVersion,
      lastUpdated: this.extractLastUpdated(content) ?? this.getLastUpdated(type),
      content,
      contentHtml: this.markdownToHtml(content),
    };
  }

  /**
   * Minimal stand-in when the markdown file is missing. Deliberately contains no
   * policy text or infrastructure detail; the canonical document is the markdown
   * shipped in backend/legal-docs.
   */
  private getDefaultDocument(type: string): string {
    const titles: Record<string, string> = {
      terms: 'Terms of Use',
      privacy: 'Privacy Policy',
      cookies: 'Cookie Policy',
      'acceptable-use': 'Acceptable Use Policy',
      dpa: 'Data Processing Agreement',
    };
    const title = titles[type] ?? 'Legal Document';
    return `# ${title}\n\nThe current version of this document is available on our website.\n`;
  }

  private getLastUpdated(type: string): string {
    const dates: Record<string, string> = {
      terms: '2024-01-15',
      privacy: '2024-01-15',
      cookies: '2024-01-15',
      'acceptable-use': '2024-01-15',
      dpa: '2024-01-15',
    };
    return dates[type] || new Date().toISOString().split('T')[0];
  }

  private extractLastUpdated(content: string): string | undefined {
    const match = content.match(/\*\*Last Updated:\s*([^*]+?)\*\*/i);
    return match?.[1]?.trim();
  }

  /**
   * Minimal block-level Markdown renderer covering what the legal docs use:
   * headings, paragraphs (line breaks preserved), unordered/ordered lists,
   * pipe tables and horizontal rules. Content is trusted (our own repo) but is
   * still HTML-escaped before inline formatting is applied.
   */
  private markdownToHtml(markdown: string): string {
    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    const blocks: string[] = [];
    const isHr = (l: string) => /^ {0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(l);
    const isHeading = (l: string) => /^(#{1,6})\s+/.test(l);
    const isTable = (l: string) => /^\s*\|.*\|\s*$/.test(l);
    const isUl = (l: string) => /^\s*[-*+]\s+/.test(l);
    const isOl = (l: string) => /^\s*\d+\.\s+/.test(l);
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.trim() === '') {
        i += 1;
        continue;
      }

      if (isHr(line)) {
        blocks.push('<hr />');
        i += 1;
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        const level = heading[1].length;
        blocks.push(`<h${level}>${this.renderInline(heading[2].trim())}</h${level}>`);
        i += 1;
        continue;
      }

      if (isTable(line)) {
        const rows: string[][] = [];
        while (i < lines.length && isTable(lines[i])) {
          rows.push(
            lines[i]
              .trim()
              .replace(/^\|/, '')
              .replace(/\|$/, '')
              .split('|')
              .map((cell) => cell.trim()),
          );
          i += 1;
        }
        const [header, , ...body] = rows;
        const head = (header ?? []).map((c) => `<th>${this.renderInline(c)}</th>`).join('');
        const bodyRows = body
          .map((row) => `<tr>${row.map((c) => `<td>${this.renderInline(c)}</td>`).join('')}</tr>`)
          .join('');
        blocks.push(`<table><thead><tr>${head}</tr></thead><tbody>${bodyRows}</tbody></table>`);
        continue;
      }

      if (isUl(line)) {
        const items: string[] = [];
        while (i < lines.length && isUl(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
          i += 1;
        }
        blocks.push(`<ul>${items.map((it) => `<li>${this.renderInline(it)}</li>`).join('')}</ul>`);
        continue;
      }

      if (isOl(line)) {
        const items: string[] = [];
        while (i < lines.length && isOl(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i += 1;
        }
        blocks.push(`<ol>${items.map((it) => `<li>${this.renderInline(it)}</li>`).join('')}</ol>`);
        continue;
      }

      const paragraph: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !isHr(lines[i]) &&
        !isHeading(lines[i]) &&
        !isTable(lines[i]) &&
        !isUl(lines[i]) &&
        !isOl(lines[i])
      ) {
        paragraph.push(lines[i].trim());
        i += 1;
      }
      blocks.push(`<p>${paragraph.map((l) => this.renderInline(l)).join('<br />')}</p>`);
    }

    return blocks.join('\n');
  }

  private renderInline(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, href: string) => {
        const url = this.normalizeUrl(href.trim());
        const attrs = /^https?:\/\//i.test(url) ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a href="${url}"${attrs}>${label}</a>`;
      })
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  private normalizeUrl(href: string): string {
    if (/^(https?:|mailto:|tel:|\/|#)/i.test(href)) return href;
    return `https://${href}`;
  }
}
