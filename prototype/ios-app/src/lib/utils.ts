import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * The type styles in globals.css set size, line height and weight, not colour. Registered as
 * font sizes so a colour class such as `text-foreground` no longer removes them in `cn`.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'lock-clock',
            'large-title',
            'section-title',
            'card-title',
            'transcript-active',
            'transcript-idle',
            'meta-caption',
            'micro-label'
          ]
        }
      ]
    }
  }
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
