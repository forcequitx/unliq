/** JSON with bigints written as tagged strings so they survive the route boundary. */
export function stringifyJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? `${item}n` : item));
}

export function parseJson<T>(text: string): T {
  return JSON.parse(text, (_key, value) => (typeof value === "string" && /^-?\d+n$/.test(value) ? BigInt(value.slice(0, -1)) : value)) as T;
}
