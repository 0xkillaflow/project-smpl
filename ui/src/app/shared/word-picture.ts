import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

// Картинки слов хранятся в БД как «внутренность» SVG (viewBox 0 0 100 100):
// только фигуры и заливки. Общие вещи — тёмная обводка, скруглённые концы и
// лёгкое дрожание линий (feTurbulence + feDisplacementMap), из-за которого
// рисунок выглядит нарисованным от руки, — добавляются здесь, в одном месте.
//
// Показываем через <img src="data:image/svg+xml,…">: так браузер не исполняет
// скрипты из SVG и не грузит внешние ресурсы, даже если админ вставит что-то лишнее.

const cache = new Map<string, string>();

export function pictureSrc(inner: string): string {
  if (!inner) return '';
  let src = cache.get(inner);
  if (!src) {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
      '<defs><filter id="w" x="-5%" y="-5%" width="110%" height="110%">' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7"/>' +
      '<feDisplacementMap in="SourceGraphic" scale="2.6"/></filter></defs>' +
      '<g filter="url(#w)" fill="none" stroke="#2a2733" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
      inner + '</g></svg>';
    src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    if (cache.size > 600) cache.clear();
    cache.set(inner, src);
  }
  return src;
}

/** Картинка слова; без картинки — ничего не рисует. */
@Component({
  selector: 'app-word-picture',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (src()) { <img [src]="src()" [alt]="alt()" [style.width.px]="size()" [style.height.px]="size()" draggable="false" /> }`,
  styles: `:host { display: inline-flex; } img { display: block; }`,
})
export class WordPicture {
  readonly svg = input<string>('');
  readonly size = input(48);
  readonly alt = input('');
  readonly src = computed(() => pictureSrc(this.svg()));
}
