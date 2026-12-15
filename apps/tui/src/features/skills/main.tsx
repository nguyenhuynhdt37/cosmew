/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {SkillsDialogProps} from './types';
import {useSkills} from './use-skills';
import {SkillsListView} from './views/list-view';
import {SkillDetailView, SkillsSaveErrorView, SkillVisibilityView} from './views/sub-views';

export function SkillsDialog(props: SkillsDialogProps) {
  const controller = useSkills(props);

  return (
    <Switch fallback={<SkillsListView controller={controller} embedded={props.embedded} />}>
      <Match when={Boolean(controller.saveError())}>
        <SkillsSaveErrorView controller={controller} embedded={props.embedded} />
      </Match>

      <Match when={controller.visibilityTarget()}>
        {skill => <SkillVisibilityView controller={controller} skill={skill} embedded={props.embedded} />}
      </Match>

      <Match when={controller.detailTarget()}>
        {skill => <SkillDetailView controller={controller} skill={skill} embedded={props.embedded} />}
      </Match>
    </Switch>
  );
}
