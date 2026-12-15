/** @jsxImportSource @opentui/solid */
import type {McpImportSource} from '@cosmew/sdk';
import {shortPath, type SetupProps} from './types';
import {CandidateReview} from './views/review-view';

export {shortPath} from './types';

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
