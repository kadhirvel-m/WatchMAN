import type { PhotoStore } from './queue';

/** Web: no app document directory; picked images are object/data URLs that live for the session. */
export const filePhotoStore: PhotoStore = {
  async persist(srcUri) {
    return srcUri;
  },
  async removeAll() {
    return undefined;
  },
};
