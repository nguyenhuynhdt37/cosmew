import {CheckCircle2, HelpCircle, MinusCircle, ShieldAlert, ShieldCheck, ShieldX} from 'lucide-react';
import {AnimatePresence, motion} from 'motion/react';
import {Badge} from '@/components/ui/badge';
import {ShikiCodeBlock} from '@/components/landing/ShikiCodeBlock';
import {TRANSLATIONS} from '@/lib/i18n';
import type {EvaluatedStage, PolicyEvaluation, StageStatus} from '@/lib/policy-playground';
import type {Locale} from '@/lib/site-config';

interface PipelineInspectorProps {
  locale: Locale;
  evaluation: PolicyEvaluation;
  selectedStageIndex: number;
  onSelectStage: (index: number) => void;
}

function statusMeta(status: StageStatus) {
  switch (status) {
    case 'pass':
      return {
        icon: CheckCircle2,
        ring: 'border-emerald-500/35 bg-emerald-500/[0.06] text-emerald-600 dark:text-emerald-400',
        badge: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      };
    case 'ask':
      return {
        icon: HelpCircle,
        ring: 'border-amber-500/45 bg-amber-500/[0.08] text-amber-600 dark:text-amber-400',
        badge: 'border-amber-500/45 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      };
    case 'deny':
      return {
        icon: ShieldX,
        ring: 'border-rose-500/50 bg-rose-500/[0.09] text-rose-600 dark:text-rose-400',
        badge: 'border-rose-500/45 bg-rose-500/12 text-rose-700 dark:text-rose-300',
      };
    case 'skip':
      return {
        icon: MinusCircle,
        ring: 'border-border bg-secondary/35 text-muted-foreground opacity-75',
        badge: 'border-border bg-secondary text-muted-foreground',
      };
  }
}

function verdictStyle(verdict: PolicyEvaluation['verdict']) {
  if (verdict === 'allow') {
    return {
      icon: ShieldCheck,
      box: 'border-emerald-500/35 bg-emerald-500/[0.06]',
      pill: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    };
  }
  if (verdict === 'ask') {
    return {
      icon: ShieldAlert,
      box: 'border-amber-500/40 bg-amber-500/[0.07]',
      pill: 'border-amber-500/45 bg-amber-500/15 text-amber-700 dark:text-amber-300',
    };
  }
  return {
    icon: ShieldX,
    box: 'border-rose-500/45 bg-rose-500/[0.07]',
    pill: 'border-rose-500/45 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  };
}

export function PipelineInspector({locale, evaluation, selectedStageIndex, onSelectStage}: PipelineInspectorProps) {
  const t = TRANSLATIONS[locale].policyPlayground;
  const vStyle = verdictStyle(evaluation.verdict);
  const VerdictIcon = vStyle.icon;
  const activeStage: EvaluatedStage = evaluation.steps[selectedStageIndex] ?? evaluation.steps[0]!;
  const activeMeta = statusMeta(activeStage.status);

  return (
    <div className="space-y-4">
      {/* Kết luận tức thì của ToolDispatcher */}
      <AnimatePresence initial={false} mode="wait">
        <motion.div
          key={`${evaluation.scenario.id}-${evaluation.mode}-${evaluation.sandboxEnabled}`}
          initial={{opacity: 0, y: 4}}
          animate={{opacity: 1, y: 0}}
          exit={{opacity: 0, y: -3}}
          transition={{duration: 0.16}}
          className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4 ${vStyle.box}`}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${vStyle.pill}`}
              >
                <VerdictIcon className="size-3" aria-hidden="true" />
                {t.verdicts[evaluation.verdict]}
              </Badge>
              <span className="font-mono text-xs font-semibold text-foreground">{evaluation.headline[locale]}</span>
            </div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">{evaluation.explanation[locale]}</p>
          </div>
          <Badge
            variant="outline"
            className="shrink-0 rounded-full border-border bg-background/80 px-2.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
          >
            {evaluation.scenario.adrTag}
          </Badge>
        </motion.div>
      </AnimatePresence>

      {/* Đường ống 9 chặng bắt buộc */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground">
          <span className="font-semibold tracking-wider text-foreground uppercase">{t.pipelineTitle}</span>
          <span>{t.stageHint}</span>
        </div>

        <div className="grid grid-cols-3 gap-2 sm:grid-cols-3 lg:grid-cols-9">
          {evaluation.steps.map((item, idx) => {
            const meta = statusMeta(item.status);
            const Icon = meta.icon;
            const isSelected = idx === selectedStageIndex;
            return (
              <motion.button
                key={item.stage.id}
                type="button"
                onClick={() => onSelectStage(idx)}
                whileHover={{y: -1}}
                transition={{duration: 0.12}}
                aria-pressed={isSelected}
                className={`relative flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border p-2.5 text-left font-mono transition-colors ${meta.ring} ${
                  isSelected
                    ? 'ring-2 ring-primary/60 ring-offset-1 ring-offset-background'
                    : 'hover:border-foreground/35'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="text-[10px] opacity-75">{item.stage.code}</span>
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                </div>
                <span className="truncate text-[11.5px] font-semibold text-foreground">{item.stage.label[locale]}</span>
                <span className="text-[9.5px] tracking-wide uppercase opacity-80">{t.statuses[item.status]}</span>
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Chi tiết chặng đang chọn + bằng chứng Shiki */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-background/70 p-4 lg:grid-cols-[1fr_1.15fr]">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="font-semibold text-primary">
              {activeStage.stage.code} · {activeStage.stage.label[locale]}
            </span>
            <Badge variant="outline" className={`rounded-full px-2 py-0 text-[10px] ${activeMeta.badge}`}>
              {t.statuses[activeStage.status]}
            </Badge>
          </div>
          <p className="text-[13px] font-medium leading-relaxed text-foreground">{activeStage.detail[locale]}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{activeStage.stage.summary[locale]}</p>
        </div>

        <div className="min-w-0 rounded-lg border border-border bg-card p-3">
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-border pb-1.5 font-mono text-[10.5px] text-muted-foreground">
            <span className="truncate">
              {evaluation.scenario.toolBadge} · {evaluation.scenario.target}
            </span>
            <span className="shrink-0 uppercase">{evaluation.scenario.lang}</span>
          </div>
          <ShikiCodeBlock code={evaluation.scenario.snippet} lang={evaluation.scenario.lang} />
        </div>
      </div>
    </div>
  );
}
