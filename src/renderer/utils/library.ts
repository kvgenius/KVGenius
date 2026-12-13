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

/** The tooltip for a ☆ Favorite button. A best is always a favorite, so its favorite cannot be removed on its own. */
export function favoriteTitle(record: Pick<GenerationRecord, 'favorite' | 'best'>): string {
  if (record.best) return 'A best is always a favorite - remove its Best first to un-favorite it';
  return record.favorite
    ? 'Remove from favorites (it stays pinned)'
    : 'A favorite is a keeper: it moves to the favorites folder and is pinned under Library > Prompts too';
}

/** The tooltip for a 🏆 Best button. */
export function bestTitle(record: Pick<GenerationRecord, 'best'>): string {
  return record.best
    ? 'Remove Best (it stays a favorite)'
    : 'Mark as one of your very best: the top tier above favorite. It is a favorite and pinned too, and easy to find with the Best filter in Library > Output';
}

/** What to tell the user after a pin, given how many pinned items now share the prompt (0 = unpinned). */
export function pinNotice(groupSize: number): string | null {
  if (groupSize <= 0) return null;
  if (groupSize === 1) return 'Pinned - find it under Library > Prompts.';
  const others = groupSize - 1;
  return `Pinned - it joins ${others} other pinned ${others === 1 ? 'picture' : 'pictures'} with this exact prompt, which share one card under Library > Prompts.`;
}
