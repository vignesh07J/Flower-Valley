import type { LetterConfig } from './letterConfig';

/**
 * ============================================================================
 * PUBLIC EXAMPLE NOTE CONFIGURATION (Safe Placeholder Template)
 * ============================================================================
 * This file is safe to commit to GitHub and contains placeholder text only.
 *
 * To customize the in-scene note locally without committing it:
 *   1. Create or edit `src/config/letterConfig.local.ts` (listed in `.gitignore`),
 *      or copy this file to `src/config/letterConfig.local.ts`.
 *   2. Replace the placeholder copy below with your own text and sign-off.
 *   3. Use `{name}` anywhere to automatically insert the name entered on the
 *      welcome screen.
 * ============================================================================
 */
export const LETTER_CONFIG_EXAMPLE: LetterConfig = {
  postmark: 'Alpine Valley Outpost',
  salutation: 'Hello {name},',
  paragraphs: [
    'Welcome to Flower Valley.',
    'Take a quiet walk along the meadow path, look around the alpine peaks, and enjoy the golden-hour sky.',
    'To display custom local text in this panel, create src/config/letterConfig.local.ts (excluded from version control via .gitignore).',
  ],
  closing: 'Warm regards,',
  signature: 'Flower Valley',
  postscript: 'P.S. Look around the valley whenever you want to visit again.',
};
