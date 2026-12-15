export type OnboardingStep = 'language' | 'theme' | 'auth' | 'security';

export function isOnboardingStep(id: string): id is OnboardingStep {
  return id === 'language' || id === 'theme' || id === 'auth' || id === 'security';
}

export function nextStep(
  done: readonly OnboardingStep[],
  hasAccount: boolean,
  hasLanguageStep = false,
): OnboardingStep | undefined {
  if (hasLanguageStep && !done.includes('language')) return 'language';
  if (!done.includes('theme')) return 'theme';
  if (!hasAccount && !done.includes('auth')) return 'auth';
  if (!done.includes('security')) return 'security';
}

export function previousStep(steps: readonly OnboardingStep[], current?: OnboardingStep): OnboardingStep | undefined {
  if (!current) return steps.at(-1);
  const index = steps.indexOf(current);
  return index > 0 ? steps[index - 1] : undefined;
}
