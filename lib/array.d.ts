// `Array.isArray` narrows an unknown to `any[]`, which spreads `any` into whatever reads the list.
// Here it narrows to `unknown[]`, so each element is checked before it's used. Types only: the
// scripts run as they are.

interface ArrayConstructor {
  isArray(value: unknown): value is unknown[];
}
