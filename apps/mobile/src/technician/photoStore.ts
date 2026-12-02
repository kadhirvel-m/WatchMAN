import { Directory, File, Paths } from 'expo-file-system';

import type { PhotoStore } from './queue';

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');

/** Copies picked/captured photos into the app's document directory so OS cache eviction cannot lose queued evidence. */
export const filePhotoStore: PhotoStore = {
  async persist(srcUri, itemId, index) {
    const dir = new Directory(Paths.document, 'surveys', safe(itemId));
    dir.create({ intermediates: true, idempotent: true });
    const dest = new File(dir, `photo-${index}.jpg`);
    if (dest.exists) dest.delete();
    new File(srcUri).copy(dest);
    return dest.uri;
  },
  async removeAll(itemId) {
    const dir = new Directory(Paths.document, 'surveys', safe(itemId));
    if (dir.exists) dir.delete();
  },
};
