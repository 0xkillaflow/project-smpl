import { Pipe, PipeTransform } from '@angular/core';
import { marked } from 'marked';

/** Renders trusted Markdown (theory written by admins). Output still goes through Angular's sanitizer. */
@Pipe({ name: 'markdown' })
export class MarkdownPipe implements PipeTransform {
  transform(md: string | null | undefined): string {
    if (!md) return '';
    return marked.parse(md, { gfm: true, breaks: true, async: false }) as string;
  }
}
