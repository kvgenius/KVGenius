import { isUpscaleFamily } from '../../shared/upscale';
import { GenerationRecord } from '../../shared/types';

/** An enlarged copy of another picture rather than something generated from a prompt. */
export function isUpscale(record: GenerationRecord): boolean {
  return isUpscaleFamily(record.modelFamily);
}

/** The tooltip for a 📌 button. A favorite is always pinned (favorite is the higher tier), so its pin cannot be undone on its own. */
export function pinTitle(record: Pick<GenerationRecord, 'pinned' | 'favorite'>): string {
  if (record.favorite) return 'A favorite is always pinned (shown under Library > Prompts) - un-favorite it first to unpin it';
  return record.pinned ? 'Unpin - remove this from Library > Prompts' : 'Pin as the example of this prompt, shown under Library > Prompts';
}

/** The tooltip for a ☆ Favorite button. */
export function favoriteTitle(record: Pick<GenerationRecord, 'favorite'>): string {
  return record.favorite
    ? 'Remove from favorites (it stays pinned)'
    : 'A favorite is a keeper: it moves to the favorites folder and is pinned under Library > Prompts too';
}

/** What to tell the user after a pin, given how many pinned items now share the prompt (0 = unpinned). */
export function pinNotice(groupSize: number): string | null {
  if (groupSize <= 0) return null;
  if (groupSize === 1) return 'Pinned - find it under Library > Prompts.';
  const others = groupSize - 1;
  return `Pinned - it joins ${others} other pinned ${others === 1 ? 'picture' : 'pictures'} with this exact prompt, which share one card under Library > Prompts.`;
}
