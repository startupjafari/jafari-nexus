// Единая размерная шкала интерактивных контролов (§9 FRONTEND_RULES).
//
// Ровно четыре размера на компонент — sm/md/lg/xl — и одна и та же высота у всех
// контролов одного размера: кнопка, поле, селект, датапикер в одной строке (шапка
// страницы, тулбар, форма) выстраиваются по высоте без ручных классов. Ширину задаёт
// содержимое: у контролов нет фиксированной ширины, только высота и отступы.
//
// Jafari Terminal: высоты — токены десктопной плотности `--control-*` (styles/desktop.css), а не
// веб-шкала StudentHub (32/36/40/44). Компактная плотность: sm 24 · md 28 · lg 32 · xl 36;
// «обычная» (настройка «Плотность интерфейса») — на 4 px больше.
// Обёртки Jafari Terminal: кнопка — `md` (обычный контрол), иконка в тулбаре и строке — `sm`,
// поле формы и селект — `lg`. `py-0` у полей: высоту держит токен, а веб-отступ `py-2`
// базового класса не оставил бы тексту места в 24 px.
export type ControlSize = 'sm' | 'md' | 'lg' | 'xl';

export const CONTROL_SIZES: ControlSize[] = ['sm', 'md', 'lg', 'xl'];

// Контролы с содержимым в строку (кнопка, триггер меню): высота + отступы + размер иконки.
export const CONTROL_SIZE: Record<ControlSize, string> = {
  sm: "h-(--control-sm) gap-1 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
  md: "h-(--control-md) gap-1.5 px-3 text-sm [&_svg:not([class*='size-'])]:size-4",
  lg: "h-(--control-lg) gap-2 px-3.5 text-sm [&_svg:not([class*='size-'])]:size-4",
  xl: "h-(--control-xl) gap-2 px-4 text-sm [&_svg:not([class*='size-'])]:size-4",
};

// Иконочные контролы: квадрат по высоте шкалы, без горизонтальных отступов.
export const CONTROL_SQUARE: Record<ControlSize, string> = {
  sm: "size-(--control-sm) gap-0 px-0 [&_svg:not([class*='size-'])]:size-4",
  md: "size-(--control-md) gap-0 px-0 [&_svg:not([class*='size-'])]:size-4",
  lg: "size-(--control-lg) gap-0 px-0 [&_svg:not([class*='size-'])]:size-4",
  xl: "size-(--control-xl) gap-0 px-0 [&_svg:not([class*='size-'])]:size-5",
};

// Поля ввода и селекты: та же высота, но свои отступы.
export const FIELD_SIZE: Record<ControlSize, string> = {
  sm: 'h-(--control-sm) px-2 py-0 text-sm',
  md: 'h-(--control-md) px-2.5 py-0 text-sm',
  lg: 'h-(--control-lg) px-2.5 py-0 text-sm',
  xl: 'h-(--control-xl) px-3 py-0 text-sm',
};

// Многострочное поле: высота задаётся содержимым, шкала задаёт минимум.
export const AREA_SIZE: Record<ControlSize, string> = {
  sm: 'min-h-14 px-2 py-1 text-sm',
  md: 'min-h-16 px-2.5 py-1.5 text-sm',
  lg: 'min-h-20 px-2.5 py-1.5 text-sm',
  xl: 'min-h-28 px-3 py-2 text-sm',
};
