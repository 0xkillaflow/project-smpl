export interface DiffToken {
  text: string;
  kind: 'same' | 'add' | 'del';
}

const norm = (w: string) => w.toLowerCase().replace(/[’‘`]/g, "'").replace(/[^a-z0-9']/g, '');

/** Word-level diff (LCS) between the learner's answer and the corrected sentence. */
export function wordDiff(from: string, to: string): DiffToken[] {
  const a = from.trim().split(/\s+/).filter(Boolean);
  const b = to.trim().split(/\s+/).filter(Boolean);
  const n = a.length, m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = norm(a[i]) === norm(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffToken[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (norm(a[i]) === norm(b[j])) { out.push({ text: b[j], kind: 'same' }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ text: a[i], kind: 'del' }); i++; }
    else { out.push({ text: b[j], kind: 'add' }); j++; }
  }
  while (i < n) out.push({ text: a[i++], kind: 'del' });
  while (j < m) out.push({ text: b[j++], kind: 'add' });
  return out;
}
