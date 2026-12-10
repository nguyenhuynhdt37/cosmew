#!/usr/bin/env bun
/**
 * Print the CHANGELOG.md section for one release version.
 *
 * Usage: bun scripts/release-notes.ts <version> [--changelog <path>] [--out <path>]
 *
 * Exits 1 when the `## [<version>]` section is missing or has no content, so a release cannot
 * ship without recording what it changed.
 */

export function extractReleaseNotes(changelog: string, version: string): string | undefined {
  const lines = changelog.split(/\r?\n/);
  const header = `## [${version}]`;
  const start = lines.findIndex(line => line === header || line.startsWith(`${header} `));
  if (start < 0) return undefined;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  const body = lines
    .slice(start + 1, end)
    .join('\n')
    .trim();
  // A section holding only sub-headings records nothing.
  const hasContent = body.split('\n').some(line => line.trim() !== '' && !line.startsWith('#'));
  return hasContent ? body : undefined;
}

async function main(argv: string[]): Promise<number> {
  const version = argv[0];
  if (!version || version.startsWith('--')) {
    console.error('Usage: bun scripts/release-notes.ts <version> [--changelog <path>] [--out <path>]');
    return 2;
  }
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const changelogPath = flag('--changelog') ?? 'CHANGELOG.md';
  const file = Bun.file(changelogPath);
  if (!(await file.exists())) {
    console.error(`${changelogPath} not found.`);
    return 1;
  }
  const notes = extractReleaseNotes(await file.text(), version);
  if (!notes) {
    console.error(
      `${changelogPath} has no content for "## [${version}]". Record what this release changes before tagging it.`,
    );
    return 1;
  }
  const out = flag('--out');
  if (out) await Bun.write(out, `${notes}\n`);
  else console.log(notes);
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
