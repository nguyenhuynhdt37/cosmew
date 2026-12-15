/** @jsxImportSource @opentui/solid */
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs, openDialogInset} from '../../../ui/dialog/open-dialog';
import type {SkillsController} from '../use-skills';

export function SkillsListView(props: {controller: SkillsController; embedded?: boolean}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);

  return (
    <OpenDialogSelect
      title={tr('Skills', 'Kỹ năng')}
      searchInTitle
      placeholder={tr('Search skills…', 'Tìm kỹ năng…')}
      options={c().options()}
      tabs={props.embedded ? undefined : c().sourceTabs()}
      selectedTab={props.embedded ? undefined : c().sourceTab()}
      onSelectTab={props.embedded ? undefined : c().selectSourceTab}
      subheader={
        props.embedded ? (
          <OpenDialogTabs
            tabs={c().sourceTabs()}
            selected={c().sourceTab()}
            onSelect={c().selectSourceTab}
            width={Math.max(16, c().size.width - openDialogInset(c().size.width) * 2)}
            isActive={!c().saving() && !c().visibilityTarget() && !c().detailTarget() && !c().saveError()}
          />
        ) : undefined
      }
      emptyText={c().emptyText()}
      noMatchText={tr('No matching skills', 'Không tìm thấy kỹ năng phù hợp')}
      notice={c().statusNotice()}
      detailLines={c().detailLines}
      spaceMode="whenEmpty"
      spaceLabel={active => (active?.value.disableModelInvocation ? undefined : tr('toggle', 'đổi chế độ'))}
      onSpace={opt => c().cycleVisibility(opt.value)}
      selectLabel={active =>
        active?.value.disableModelInvocation ? tr('details', 'chi tiết') : tr('visibility', 'hiển thị')
      }
      onSelect={opt => {
        if (opt.value.disableModelInvocation) {
          c().setDetailTargetName(opt.value.name);
        } else {
          c().setVisibilityTargetName(opt.value.name);
        }
      }}
      onQueryChange={c().setSearchQuery}
      onClose={c().handleCancelOrClose}
      closeLabel={c().closeLabel()}
      keybinds={c().keybinds()}
      width={c().size.width}
      embedded={props.embedded}
      isActive={!c().saving()}
    />
  );
}
