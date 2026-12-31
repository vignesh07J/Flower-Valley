import { LETTER_CONFIG_EXAMPLE } from './letterConfig.example';

/**
 * ============================================================================
 * PERSONAL LETTER LOADER
 * ============================================================================
 * Loads private personal letter content from `src/config/letterConfig.local.ts`
 * (gitignored) when present locally, and falls back seamlessly to the public
 * placeholder template in `src/config/letterConfig.example.ts` so fresh clones
 * or public builds remain completely private and always compile cleanly.
 * ============================================================================
 */

export interface LetterConfig {
  /** Small stamped header or postmark date shown at the top of the paper */
  postmark: string;
  /** Opening line, e.g. "Dearest {name}," */
  salutation: string;
  /** Body paragraphs of the letter */
  paragraphs: string[];
  /** Closing sign-off line above the signature */
  closing: string;
  /** Signature displayed at the bottom of the letter */
  signature: string;
  /** Optional short postscript below the signature */
  postscript?: string;
}

const localModules = import.meta.glob<{ LETTER_CONFIG?: LetterConfig }>(
  './letterConfig.local.ts',
  { eager: true },
);

const localLetterConfig = localModules['./letterConfig.local.ts']?.LETTER_CONFIG;

export const LETTER_CONFIG: LetterConfig = localLetterConfig ?? LETTER_CONFIG_EXAMPLE;

/**
 * Resolves `{name}` tokens safely while falling back gracefully if no name
 * was entered.
 */
export function formatLetterText(template: string, visitorName: string): string {
  const safeName = visitorName.trim() || 'Explorer';
  return template.replace(/\{name\}/g, safeName);
}
