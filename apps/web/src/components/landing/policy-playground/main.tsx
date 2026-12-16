import {useMemo, useState} from 'react';
import {Shield, ShieldCheck} from 'lucide-react';
import {MotionConfig, motion} from 'motion/react';
import {Badge} from '@/components/ui/badge';
import {Card} from '@/components/ui/card';
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';
import {PERMISSION_MODES, type PermissionModeId} from '@/lib/cosmew-theme';
import {TRANSLATIONS} from '@/lib/i18n';
import {
  POLICY_SCENARIOS,
  evaluatePolicyScenario,
  type PolicyEvaluation,
  type PolicyScenarioId,
} from '@/lib/policy-playground';
import type {Locale} from '@/lib/site-config';
import {PipelineInspector} from './PipelineInspector';

interface PolicyPlaygroundSectionProps {
  locale: Locale;
}

function defaultStageIndexFor(evaluation: PolicyEvaluation): number {
  const denyIdx = evaluation.steps.findIndex(item => item.status === 'deny');
  if (denyIdx !== -1) return denyIdx;
  const askIdx = evaluation.steps.findIndex(item => item.status === 'ask');
  if (askIdx !== -1) return askIdx;
  const executeIdx = evaluation.steps.findIndex(item => item.stage.id === 'execute');
  return executeIdx !== -1 ? executeIdx : 3;
}

export function PolicyPlaygroundSection({locale}: PolicyPlaygroundSectionProps) {
  const t = TRANSLATIONS[locale].policyPlayground;
  const [scenarioId, setScenarioId] = useState<PolicyScenarioId>('bash-test');
  const [mode, setMode] = useState<PermissionModeId>('default');
  const [sandboxEnabled, setSandboxEnabled] = useState(false);

  const evaluation = useMemo(
    () => evaluatePolicyScenario(scenarioId, mode, sandboxEnabled),
    [scenarioId, mode, sandboxEnabled],
  );
  const [selectedStageIndex, setSelectedStageIndex] = useState(() => defaultStageIndexFor(evaluation));

  const selectScenario = (nextId: PolicyScenarioId) => {
    setScenarioId(nextId);
    setSelectedStageIndex(defaultStageIndexFor(evaluatePolicyScenario(nextId, mode, sandboxEnabled)));
  };

  const selectMode = (nextMode: PermissionModeId) => {
    setMode(nextMode);
    setSelectedStageIndex(defaultStageIndexFor(evaluatePolicyScenario(scenarioId, nextMode, sandboxEnabled)));
  };

  const toggleSandbox = () => {
    const nextSandbox = !sandboxEnabled;
    setSandboxEnabled(nextSandbox);
    setSelectedStageIndex(defaultStageIndexFor(evaluatePolicyScenario(scenarioId, mode, nextSandbox)));
  };

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider delayDuration={180}>
        <Card
          data-testid="policy-playground"
          className="mt-8 gap-0 overflow-hidden rounded-2xl border border-border bg-card py-0 shadow-none"
        >
          {/* Thanh tiêu đề & bộ công tắc Permission Mode / OS Sandbox */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-secondary/45 px-5 py-3.5">
            <div className="flex items-center gap-2 font-mono text-xs">
              <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
              <span className="font-semibold text-foreground">{t.badge}</span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Chọn chế độ quyền */}
              <div className="flex items-center gap-1.5">
                <span className="hidden font-mono text-[11px] text-muted-foreground sm:inline">{t.modeLabel}:</span>
                <div
                  role="group"
                  aria-label={t.modeLabel}
                  className="inline-flex rounded-full border border-border bg-background p-0.5 font-mono text-[11px]"
                >
                  {PERMISSION_MODES.map(item => {
                    const active = item.id === mode;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectMode(item.id)}
                        aria-pressed={active}
                        className={`relative cursor-pointer rounded-full px-2.5 py-0.5 transition-colors ${
                          active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {active ? (
                          <motion.span
                            layoutId="policy-mode-pill"
                            transition={{type: 'spring', stiffness: 460, damping: 34}}
                            className="absolute inset-0 rounded-full border border-primary/45 bg-primary/12"
                          />
                        ) : null}
                        <span className="relative z-10 font-medium">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Công tắc OS Sandbox */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sandboxEnabled}
                    onClick={toggleSandbox}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[11px] transition-colors ${
                      sandboxEnabled
                        ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Shield className="size-3" aria-hidden="true" />
                    <span>
                      {t.sandboxLabel}: <strong>{sandboxEnabled ? t.sandboxOn : t.sandboxOff}</strong>
                    </span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-xs font-sans text-xs">
                  {locale === 'vi'
                    ? 'Mặc định tắt theo ADR 0081. Bật /sandbox để cô lập lệnh shell bằng Seatbelt (macOS) hoặc Bubblewrap (Linux) kèm proxy lọc domain.'
                    : 'Off by default (ADR 0081). Enable /sandbox to isolate shell commands with Seatbelt (macOS) or Bubblewrap (Linux) plus the domain-gated proxy.'}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>

          {/* Bộ chọn 5 kịch bản thật + Inspector 9 chặng */}
          <div className="space-y-4 p-5">
            <div className="space-y-2">
              <p className="font-mono text-[11px] font-medium text-muted-foreground">{t.scenarioLabel}</p>
              <Tabs value={scenarioId} onValueChange={v => selectScenario(v as PolicyScenarioId)}>
                <TabsList className="grid w-full grid-cols-1 gap-1.5 rounded-xl border border-border bg-secondary/40 p-1.5 group-data-[orientation=horizontal]/tabs:h-auto sm:grid-cols-2 lg:grid-cols-5">
                  {POLICY_SCENARIOS.map(item => {
                    const active = item.id === scenarioId;
                    return (
                      <TabsTrigger
                        key={item.id}
                        value={item.id}
                        className="relative h-auto min-h-10 w-full flex-none justify-start rounded-lg border-0 px-2.5 py-2 font-mono text-[11.5px] whitespace-normal text-muted-foreground shadow-none data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
                      >
                        {active ? (
                          <motion.span
                            layoutId="policy-scenario-pill"
                            transition={{type: 'spring', stiffness: 460, damping: 34}}
                            className="absolute inset-0 rounded-lg border border-primary/45 bg-background shadow-xs"
                          />
                        ) : null}
                        <span className="relative z-10 flex min-w-0 flex-col items-start gap-1 text-left">
                          <Badge variant="outline" className="rounded px-1.5 py-0 font-mono text-[9.5px] text-primary">
                            {item.toolBadge}
                          </Badge>
                          <span className="leading-snug font-medium">{item.label[locale]}</span>
                        </span>
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </Tabs>
            </div>

            <PipelineInspector
              locale={locale}
              evaluation={evaluation}
              selectedStageIndex={selectedStageIndex}
              onSelectStage={setSelectedStageIndex}
            />
          </div>
        </Card>
      </TooltipProvider>
    </MotionConfig>
  );
}
