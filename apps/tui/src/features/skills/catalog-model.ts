import type {SkillMetadata, SkillVisibility} from '@cosmew/contracts';
import type {OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import {GROUP_LABELS, SOURCES, VISIBILITY_LABELS, visibilityTone} from './types';

export type SkillDiagnosticItem = {
  code: string;
  path?: string;
  tone: 'error' | 'warning';
};

export type TranslateFn = (en: string, vi: string) => string;

export function resolveSkillVisibility(
  skill: SkillMetadata,
  changes: Record<string, SkillVisibility>,
): SkillVisibility {
  return Object.hasOwn(changes, skill.name)
    ? changes[skill.name]!
    : (skill.visibility ?? (skill.disableModelInvocation ? 'user-invocable-only' : 'on'));
}

export function countSkillsBySource(skills: readonly SkillMetadata[]) {
  const counts = {all: 0, project: 0, user: 0, system: 0};
  for (const skill of skills) {
    counts.all++;
    counts[skill.source]++;
  }
  return counts;
}

export function buildSkillsOverviewSummary(
  allSkills: readonly SkillMetadata[],
  changes: Record<string, SkillVisibility>,
  estimates: ReadonlyMap<SkillMetadata, number>,
  tr: TranslateFn,
) {
  let enabledCount = 0;
  let restrictedCount = 0;
  let offCount = 0;
  let totalActiveTokens = 0;
  for (const skill of allSkills) {
    const vis = resolveSkillVisibility(skill, changes);
    if (vis === 'on') {
      enabledCount++;
      totalActiveTokens += estimates.get(skill) ?? 0;
    } else if (vis === 'off') {
      offCount++;
    } else {
      restrictedCount++;
    }
  }
  const parts = [
    tr(`${allSkills.length} ${allSkills.length === 1 ? 'skill' : 'skills'}`, `${allSkills.length} kỹ năng`),
  ];
  if (enabledCount > 0) parts.push(tr(`${enabledCount} enabled`, `${enabledCount} đã bật`));
  if (restrictedCount > 0) parts.push(tr(`${restrictedCount} restricted`, `${restrictedCount} bị giới hạn`));
  if (offCount > 0) parts.push(tr(`${offCount} disabled`, `${offCount} đã tắt`));
  parts.push(tr(`~${totalActiveTokens} active tokens`, `~${totalActiveTokens} token đang dùng`));
  return {
    totalCount: allSkills.length,
    text: parts.join(' · '),
  };
}

export function filterDiagnosticsForSkill<T extends {path?: string}>(
  all: readonly T[],
  skill: SkillMetadata | undefined,
): T[] {
  if (!skill || all.length === 0) return [];
  return all.filter(
    d =>
      !d.path ||
      d.path === skill.path ||
      d.path === skill.shortPath ||
      (skill.directory && d.path.startsWith(skill.directory)),
  );
}

export function groupSkillsBySource(
  skills: readonly SkillMetadata[],
  estimates: ReadonlyMap<SkillMetadata, number>,
  byTokens: boolean,
): Record<(typeof SOURCES)[number], SkillMetadata[]> {
  const grouped: Record<(typeof SOURCES)[number], SkillMetadata[]> = {
    project: [],
    user: [],
    system: [],
  };
  for (const skill of skills) {
    grouped[skill.source].push(skill);
  }
  for (const source of SOURCES) {
    grouped[source].sort(
      (a, b) => (byTokens ? (estimates.get(b) ?? 0) - (estimates.get(a) ?? 0) : 0) || a.name.localeCompare(b.name),
    );
  }
  return grouped;
}

export function buildSkillSelectOptions(params: {
  skills: readonly SkillMetadata[];
  changes: Record<string, SkillVisibility>;
  estimates: ReadonlyMap<SkillMetadata, number>;
  showGroup: boolean;
  compactFooter: boolean;
  groupLabels: Record<(typeof SOURCES)[number], string>;
  visibilityLabels: Record<SkillVisibility, string>;
  visibilityBadges: Record<SkillVisibility, string>;
  tr: TranslateFn;
}): OpenDialogSelectOption<SkillMetadata>[] {
  const {skills, changes, estimates, showGroup, compactFooter, groupLabels, visibilityLabels, visibilityBadges, tr} =
    params;
  return skills.map(skill => {
    const visibility = resolveSkillVisibility(skill, changes);
    const skillTokens = estimates.get(skill) ?? 0;
    const lockedSuffix = skill.disableModelInvocation ? tr(' · locked', ' · đã khóa') : '';
    const tokenSuffix = compactFooter ? '' : ` · ~${skillTokens}t`;
    const searchLabels = `${GROUP_LABELS[skill.source]} ${skill.shortPath} ${VISIBILITY_LABELS[visibility]}`;
    return {
      id: skill.name,
      value: skill,
      title: skill.name,
      description: skill.description,
      category: showGroup ? groupLabels[skill.source] : undefined,
      footer: `${visibilityBadges[visibility]}${lockedSuffix}${tokenSuffix}`,
      footerTone: visibilityTone(visibility),
      searchText: `/${skill.name} ${skill.source} ${searchLabels}${tr('', ` ${groupLabels[skill.source]} ${visibilityLabels[visibility]}`)}`,
    };
  });
}
