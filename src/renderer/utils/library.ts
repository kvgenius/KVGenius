import { isUpscaleFamily } from '../../shared/upscale';
import { GenerationRecord } from '../../shared/types';

/** An enlarged copy of another picture rather than something generated from a prompt. */
export function isUpscale(record: GenerationRecord): boolean {
  return isUpscaleFamily(record.modelFamily);
}

/** The tooltip for a ☆ Favorite button. */
export function favoriteTitle(record: Pick<GenerationRecord, 'favorite'>): string {
  return record.favorite
    ? 'Remove from favorites'
    : 'A favorite is a keeper: it moves to the favorites folder and is shown under Library > Prompts';
}
