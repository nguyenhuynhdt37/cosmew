/** @jsxImportSource @opentui/solid */
import type {McpImportSource} from '@cosmew/sdk';
import {CandidateReview} from './review';
import type {SetupProps} from './paste';

export function ImportSetup(props: SetupProps & {sources: McpImportSource[]}) {
  return (
    <CandidateReview
      {...props}
      mode="import"
      groups={props.sources.map(source => ({
        label: `${source.label} · ${source.path}`,
        items: source.candidates.map(candidate => ({candidate, alreadyConfigured: candidate.alreadyConfigured})),
        problems: source.problems,
      }))}
    />
  );
}
