import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export type DoodleName = 'pencil' | 'star' | 'arrow' | 'bulb' | 'book' | 'chat' | 'cup' | 'sun' | 'moon' | 'spark' | 'check' | 'cross';

/** Small hand-drawn line icons (stroke = currentColor). */
@Component({
  selector: 'app-doodle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 48 48" fill="none" stroke="currentColor"
         stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      @switch (name()) {
        @case ('pencil') {
          <path d="M9 39l3.5-10.5L33 8c2-2 5-1.6 6.6.2 1.7 1.8 1.6 4.6-.3 6.4L19 35.2 9 39z" />
          <path d="M29.5 11.5l6.8 6.6M12.4 28.7l6.6 6.4" /><path d="M9.6 37.6c1.3-.4 2.2-.8 3-1.6" />
        }
        @case ('star') { <path d="M24 6.5l5.2 11 12 1.4-8.9 8.1 2.4 11.8L24 32.6l-10.6 6.3 2.3-11.8-8.8-8.2 12-1.3z" /> }
        @case ('arrow') { <path d="M6 30c8-10 20-15 33-12" /><path d="M32 11.5l7.6 6.8-7.8 5.6" /> }
        @case ('bulb') {
          <path d="M17 31c-4-3-6-7-5.4-11.7C12.5 12.4 18 8 24.3 8.2 31 8.5 36 13.6 35.8 20c-.1 4.6-2.6 8-6 11" />
          <path d="M18 31.5c3.8.7 7.6.6 11.6-.1M19 36.5c3 .6 6 .6 9 0M21.5 41c1.7.4 3.3.4 5 0" />
          <path d="M24 3.5v-.1M9 9.5l-2-2M39 9.5l2-2" />
        }
        @case ('book') {
          <path d="M24 12c-5-3.5-11-4.3-17-3v28c6-1.2 12-.4 17 3 5-3.4 11-4.2 17-3V9c-6-1.3-12-.5-17 3z" /><path d="M24 12.5v27" />
        }
        @case ('chat') {
          <path d="M8 12c0-2.5 2-4.3 4.6-4.4 7.5-.4 15-.4 22.6 0C37.8 7.8 40 9.6 40 12.2v13.6c0 2.6-2 4.5-4.6 4.6-4 .2-8 .2-12 .1L14 38l1.6-7.7c-1.4 0-2.6-.1-3.6-.2C9.6 30 8 28.2 8 25.6z" />
          <path d="M16 17h16M16 23h10" />
        }
        @case ('cup') {
          <path d="M9 18h25c.3 8-1 14-4.4 18.5-1.2 1.6-3 2.5-5 2.5h-6.3c-2 0-3.8-.9-5-2.5C9.9 32 8.7 26 9 18z" />
          <path d="M34 21.5c3.5-.6 6 1 5.8 4-.2 3-3.4 4.6-7 4" /><path d="M17 6c-1.5 2 1.5 4 0 6.5M24 5c-1.5 2 1.5 4 0 6.5" />
        }
        @case ('sun') {
          <circle cx="24" cy="24" r="8" />
          <path d="M24 5v5M24 38v5M5 24h5M38 24h5M10.5 10.5l3.5 3.5M34 34l3.5 3.5M10.5 37.5l3.5-3.5M34 14l3.5-3.5" />
        }
        @case ('moon') { <path d="M33.5 30.6C24.6 32.4 16.4 25 17.5 16c.4-3 1.6-5.5 3.3-7.6C12.3 9.6 6.6 17.4 8.2 26c1.6 8.6 10.3 14.3 18.8 12.4 4.3-1 7.8-3.6 10-7.1-1.1-.4-2.3-.6-3.5-.7z" /><path d="M36 9l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" /> }
        @case ('spark') { <path d="M24 6c1 9 3.5 13 12 18-8.5 5-11 9-12 18-1-9-3.5-13-12-18 8.5-5 11-9 12-18z" /> }
        @case ('check') { <path d="M8 25.5c4 3 7 6.5 9.5 11C23 25 30 15.5 41 8" /> }
        @case ('cross') { <path d="M11 10c8 8.5 17 18.5 26.5 28M37 10.5C28 18 19 27.5 11.5 38" /> }
      }
    </svg>
  `,
  styles: `:host { display: inline-flex; line-height: 0; }`,
})
export class Doodle {
  readonly name = input.required<DoodleName>();
  readonly size = input(28);
}
