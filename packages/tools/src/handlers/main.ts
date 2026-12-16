import type {ToolDispatcherOptions} from '../context/types';
import {FileSystemRuntime} from '../runtimes/filesystem';
import {commandHandler} from './exec/command';
import {stdinHandler} from './exec/stdin';
import {toolOutputHandler} from './exec/tool-output';
import {ApplyPatchHandler} from './fs/apply-patch';
import {EditHandler, MultiEditHandler, WriteHandler} from './fs/file-edit';
import {fileHandlers} from './fs/filesystem';
import {restoreCheckpointHandler} from './fs/restore-checkpoint';
import {lspHandler} from './lsp/lsp-handler';
import {lspRenameHandler} from './lsp/lsp-rename';
import {agentControlHandlers, agentHandler} from './workflow/agent';
import {enterPlanHandler, writePlanHandler} from './workflow/enter-plan';
import {exitPlanHandler} from './workflow/exit-plan';
import {imageGenerationHandler} from './workflow/image-generation';
import {memoryHandler} from './workflow/memory';
import {planHandler} from './workflow/plan';
import {questionHandler} from './workflow/question';
import {settingsViewHandler} from './workflow/settings-view';
import {skillHandler} from './workflow/skill';
import {webFetchHandler} from './workflow/web-fetch';
import {webSearchHandler} from './workflow/web-search';

export function createHandlers(options: ToolDispatcherOptions, filesystem = new FileSystemRuntime(options)) {
  return [
    ...fileHandlers(options, filesystem),
    restoreCheckpointHandler(options),
    skillHandler(options),
    memoryHandler(options),
    ...(options.settingsView ? [settingsViewHandler(options.settingsView)] : []),
    ...(options.outputArchive ? [toolOutputHandler(options)] : []),
    commandHandler(options),
    stdinHandler(options),
    new ApplyPatchHandler(options, filesystem.ledger),
    new EditHandler(options, filesystem.ledger),
    new MultiEditHandler(options, filesystem.ledger),
    new WriteHandler(options, filesystem.ledger),
    planHandler(options),
    enterPlanHandler(options),
    writePlanHandler(options),
    exitPlanHandler(options),
    questionHandler(options),
    webSearchHandler(options),
    webFetchHandler(options),
    imageGenerationHandler(options),
    lspHandler(options),
    lspRenameHandler(options, filesystem.ledger),
    agentHandler(options),
    ...agentControlHandlers(options),
  ];
}
