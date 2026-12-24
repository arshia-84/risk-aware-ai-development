export const ARTIFACT_PATH_PATTERN = /^(?:src|tests)\/(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:ts|tsx|js|mjs)$/;

export function isArtifactPath(path: string): boolean {
  return path.length <= 160 && ARTIFACT_PATH_PATTERN.test(path) && !path.includes("\\");
}

export function isTestPath(path: string): boolean {
  return path.startsWith("tests/") && /\.(?:test|spec)\.(?:ts|tsx|js|mjs)$/.test(path);
}
