import { content } from './generated-content';
import { t } from './i18n';

export const ITEM = new Proxy<string[]>([], {
  get(_target, prop) {
    if (prop === 'length') return content.items.length;
    const index = Number(prop);
    const entry = Number.isInteger(index) ? content.items[index] : undefined;
    return entry ? t(entry.nameKey) : '';
  },
});

export function itemDescription(item: number) {
  const entry = content.items[item];
  return entry ? t(entry.descriptionKey) : '';
}

export const MACHINE = new Proxy<{ name: string; detail: string }[]>([], {
  get(_target, prop) {
    if (prop === 'length') return content.machines.length;
    const index = Number(prop);
    const entry = Number.isInteger(index) ? content.machines[index] : undefined;
    return entry ? { name: t(entry.nameKey), detail: t(entry.descriptionKey) } : { name: '', detail: '' };
  },
});

export const ERRORS = new Proxy<Record<number, string>>({}, {
  get(_target, prop) {
    const code = Number(prop);
    if (!Number.isInteger(code) || code >= 0) return undefined;
    return t(`errors.${-code}`);
  },
});

export function statusText(code: number) {
  return t(`status.${code}`);
}
