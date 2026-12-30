// A lookup that the code knows is there. `noUncheckedIndexedAccess` types every index as maybe
// missing. This fails where the value was expected, rather than passing undefined on.

/** `value`, which must not be undefined. `what` names it in the error. */
export function must<T>(value: T | undefined, what = 'value'): T {
  if (value === undefined) throw new Error(`missing ${what}`);
  return value;
}

/** `value`, which must be neither null nor undefined. `what` names it in the error. */
export function present<T>(value: T, what = 'value'): NonNullable<T> {
  if (value === undefined || value === null) throw new Error(`missing ${what}`);
  return value;
}
