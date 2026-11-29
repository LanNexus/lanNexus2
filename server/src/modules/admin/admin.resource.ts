import { Resource } from '../../shared/resources/resource';

export type AdminUserSerializable = {
  id: number;
  email: string | null;
  displayName: string | null;
  avatarOptions?: unknown;
  role: string;
  cloudLinked?: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export class AdminUserResource extends Resource<AdminUserSerializable> {
  toArray() {
    return {
      id: this.data.id,
      email: this.data.email,
      displayName: this.data.displayName,
      avatarOptions: this.data.avatarOptions,
      role: this.data.role,
      ...(this.data.cloudLinked ? { cloudLinked: true } : {}),
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}
