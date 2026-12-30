// The type tests give JSON they parse. Its shape is checked by the assertions on it, so members
// are read through this type rather than through `any`.

export interface Json {
  [key: string]: Json;
}
