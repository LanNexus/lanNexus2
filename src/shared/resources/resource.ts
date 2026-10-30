/**
 * Base API Resource — inspired by Laravel's API Resources.
 *
 * Extend this class and implement `toArray()` to define how a model
 * is serialized for API responses. Use the static helpers for single
 * items or collections:
 *
 *   UserResource.make(user)           // single
 *   UserResource.collection(users)    // array
 */
export abstract class Resource<T> {
  constructor(protected data: T) {}

  /** Transform the underlying data into a JSON-safe object. */
  abstract toArray(): Record<string, unknown>;

  /** Create a serialized representation of a single item. */
  static make<T>(
    this: new (data: T) => Resource<T>,
    data: T,
  ): Record<string, unknown> {
    return new this(data).toArray();
  }

  /** Create a serialized representation of a collection of items. */
  static collection<T>(
    this: new (data: T) => Resource<T>,
    items: T[],
  ): Record<string, unknown>[] {
    return items.map((item) => new this(item).toArray());
  }
}
