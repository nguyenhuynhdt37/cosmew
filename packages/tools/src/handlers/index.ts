import type {ToolDispatcherOptions} from '../context';
import {FileSystemRuntime} from '../runtimes/filesystem';
import {toolOutputHandler} from './tool-output';
import {memoryHandler} from './memory';
import {skillHandler} from './skill';
import {fileHandlers} from './filesystem';
import {restoreCheckpointHandler} from './restore-checkpoint';
import {ApplyPatchHandler} from './apply-patch';
import {stdinHandler} from './stdin';
import {commandHandler} from './command';
import {EditHandler, MultiEditHandler, WriteHandler} from './file-edit';
import {planHandler} from './plan';
import {enterPlanHandler, writePlanHandler} from './enter-plan';
import {exitPlanHandler} from './exit-plan';
import {questionHandler} from './question';
import {webFetchHandler} from './web-fetch';
import {webSearchHandler} from './web-search';
import {lspHandler, lspRenameHandler} from './lsp';
import {agentControlHandlers, agentHandler} from './agent';
import {settingsViewHandler} from './settings-view';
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
    lspHandler(options),
    lspRenameHandler(options, filesystem.ledger),
    agentHandler(options),
    ...agentControlHandlers(options),
  ];
}
