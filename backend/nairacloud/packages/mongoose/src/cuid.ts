const rand = (n: number): string => {
  let s = '';
  while (s.length < n) {
    s += Math.random().toString(36).slice(2);
  }
  return s.slice(0, n);
};

export function genCuid(): string {
  return `c${Date.now().toString(36)}${rand(13)}`;
}
