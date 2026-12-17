export type DeepReadonly<T> = T extends (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;

/** Recursively freezes a config object so it is read-only at runtime too. */
export function deepFreeze<T extends object>(value: T): DeepReadonly<T> {
  for (const key of Object.keys(value)) {
    const child: unknown = (value as Record<string, unknown>)[key];
    if (
      typeof child === 'object' &&
      child !== null &&
      !Object.isFrozen(child)
    ) {
      deepFreeze(child);
    }
  }
  return Object.freeze(value) as DeepReadonly<T>;
}
