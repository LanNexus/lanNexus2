import { env } from '@/config';
import type { LibraryFile } from '@/db/schema';
import { Resource } from '@/shared/resources/resource';

export class LibraryFileResource extends Resource<LibraryFile> {
  toArray() {
    return {
      id: this.data.id,
      name: this.data.name,
      description: this.data.description,
      os: this.data.os,
      originalFilename: this.data.originalFilename,
      size: this.data.size,
      downloadUrl: `${env.API_PREFIX}/library-files/${this.data.id}/download`,
      createdAt: this.data.createdAt,
    };
  }
}
