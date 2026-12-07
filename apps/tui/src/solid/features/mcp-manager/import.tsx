/** @jsxImportSource @opentui/solid */
import type {McpImportSource} from '@cosmew/sdk';
import {CandidateReview} from './review';
import type {SetupProps} from './paste';

/** Keep the file recognisable on narrow terminals: `~/…` stays, long absolute paths keep their tail. */
export function shortPath(path: string): string {
  if (path.length <= 48) return path;
  const parts = path.split('/');
  return '…/' + parts.slice(-3).join('/');
}

export function ImportSetup(props: SetupProps & {sources: McpImportSource[]}) {
  return (
    <CandidateReview
      {...props}
      mode="import"
      groups={props.sources.map(source => ({
        label: `${source.label} · ${shortPath(source.path)}`,
        items: source.candidates.map(candidate => ({candidate, alreadyConfigured: candidate.alreadyConfigured})),
        problems: source.problems,
      }))}
    />
  );
}
