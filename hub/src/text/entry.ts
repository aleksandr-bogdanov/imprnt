// One line of the text catalog (X18): its English words, and whether it is shown only at the CLI or says a step the
// Hub has no button for yet (X03).
export interface Entry { readonly en: string; readonly cli?: true; readonly gap?: true }

export const cli = (en: string): Entry => ({ en, cli: true });
export const gap = (en: string): Entry => ({ en, gap: true });
export const board = (en: string): Entry => ({ en });
export const cliGap = (en: string): Entry => ({ en, cli: true, gap: true });
