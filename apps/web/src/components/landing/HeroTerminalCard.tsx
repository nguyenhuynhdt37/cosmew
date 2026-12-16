import {useRef, useState, type KeyboardEvent} from 'react';
import {Check, FileDiff, Image, Lock, ShieldCheck} from 'lucide-react';
import {HERO_TERMINAL_SCENARIOS, type HeroDemoId, type HeroDemoLine} from '@/lib/landing-terminal-demos';
import type {Locale} from '@/lib/site-config';

interface HeroTerminalCardProps {
  readonly locale: Locale;
}

function ScenarioIcon({id}: {readonly id: HeroDemoId}) {
  if (id === 'patch') return <FileDiff className="size-3.5 shrink-0" aria-hidden="true" />;
  if (id === 'image') return <Image className="size-3.5 shrink-0" aria-hidden="true" />;
  return <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />;
}

function getLineClass(kind: HeroDemoLine['kind']): string {
  switch (kind) {
    case 'add':
      return 'hero-term-line is-add';
    case 'remove':
      return 'hero-term-line is-remove';
    case 'info':
      return 'hero-term-line is-info';
    case 'success':
      return 'hero-term-line is-success';
    case 'warn':
      return 'hero-term-line is-warn';
    default:
      return 'hero-term-line is-meta';
  }
}

export function HeroTerminalCard({locale}: HeroTerminalCardProps) {
  const [activeId, setActiveId] = useState<HeroDemoId>('patch');
  const [selectedApproval, setSelectedApproval] = useState<number | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const scenario = HERO_TERMINAL_SCENARIOS.find(item => item.id === activeId) ?? HERO_TERMINAL_SCENARIOS[0]!;
  const approval = scenario.approvalPrompt?.[locale];

  const selectScenario = (id: HeroDemoId, focusTab = false) => {
    setActiveId(id);
    setSelectedApproval(null);
    if (focusTab) tabRefs.current[id]?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = HERO_TERMINAL_SCENARIOS.length;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % count;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + count) % count;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = count - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    const nextScenario = HERO_TERMINAL_SCENARIOS[nextIndex];
    if (nextScenario) selectScenario(nextScenario.id, true);
  };

  return (
    <div className="hero-term-shell" data-testid="hero-terminal-card">
      <div className="hero-term-card">
        {/* Window Chrome */}
        <div className="hero-term-chrome">
          <div className="hero-term-chrome-left">
            <span className="window-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="hero-term-repo">{scenario.repoPath}</span>
          </div>
          <span className="hero-term-pipeline">{scenario.commandTag}</span>
        </div>

        {/* Scenario Switcher Tabs */}
        <div
          role="tablist"
          aria-label={locale === 'vi' ? 'Chọn kịch bản terminal Cosmew' : 'Select Cosmew terminal scenario'}
          className="hero-term-tabs"
        >
          {HERO_TERMINAL_SCENARIOS.map((item, index) => {
            const active = item.id === scenario.id;
            return (
              <button
                key={item.id}
                ref={el => {
                  tabRefs.current[item.id] = el;
                }}
                id={`hero-demo-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`hero-demo-panel-${item.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => selectScenario(item.id)}
                onKeyDown={event => handleKeyDown(event, index)}
                className={active ? 'hero-term-tab is-active' : 'hero-term-tab'}
              >
                <ScenarioIcon id={item.id} />
                <span>{item.tabLabel[locale]}</span>
              </button>
            );
          })}
        </div>

        {/* Active Scenario Transcript */}
        <div
          id={`hero-demo-panel-${scenario.id}`}
          role="tabpanel"
          aria-labelledby={`hero-demo-tab-${scenario.id}`}
          className="hero-term-body"
        >
          <p className="hero-term-prompt">
            <span className="hero-term-chevron" aria-hidden="true">
              ❯
            </span>
            <span>{scenario.prompt[locale]}</span>
          </p>

          <div className="hero-term-tool-block">
            <div className="hero-term-tool-head">
              <span className="hero-term-tool-title">
                <span className="hero-term-tool-dot" aria-hidden="true" />
                <span>{scenario.toolTitle}</span>
              </span>
              <span className="hero-term-tool-meta">{scenario.toolMeta[locale]}</span>
            </div>

            <div className="hero-term-output" role="region" aria-label={scenario.toolTitle}>
              {scenario.lines.map((line, idx) => (
                <div key={`${scenario.id}-${idx}`} className={getLineClass(line.kind)}>
                  <code>{line.text}</code>
                </div>
              ))}
            </div>
          </div>

          {approval ? (
            <div className="hero-term-approval">
              <div className="hero-term-approval-head">
                <span className="hero-term-approval-title">{approval.title}</span>
                {selectedApproval !== null ? (
                  <span className="hero-term-approved-pill">
                    <Check className="size-3" aria-hidden="true" />
                    <span>{locale === 'vi' ? 'Đã áp dụng' : 'Applied'}</span>
                  </span>
                ) : null}
              </div>
              <div className="hero-term-approval-actions">
                {approval.options.map((label, idx) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={selectedApproval === idx}
                    onClick={() => setSelectedApproval(idx)}
                    className={
                      selectedApproval === idx ? 'hero-term-approval-btn is-selected' : 'hero-term-approval-btn'
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* Bottom Status Bar */}
        <div className="hero-term-status">
          <div className="hero-term-status-left">
            <span className="hero-term-mode-badge">{scenario.statusMode}</span>
            <span className="hero-term-model">{scenario.statusModel}</span>
          </div>
          <span className="hero-term-vault">
            <Lock className="size-3 shrink-0" aria-hidden="true" />
            <span>{scenario.statusVault}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
